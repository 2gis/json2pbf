import { test, expect } from '@playwright/test';
import { codecs } from '../demo/config';
import { JsonType, packJson, PackMethod, PackOptions, unpackJson, UnpackMethod } from 'src/json2pbf';
import { PbfWriter } from 'pbf';
import { readFileSync } from 'fs';

type Configuration = { arraySize: number, iterations: number };  

const configurations: Configuration[] = [
  { arraySize: 10**4, iterations: 1000 },
  { arraySize: 10**5, iterations: 100 },
  { arraySize: 10**6, iterations: 10},
  { arraySize: 10**7, iterations: 1 },
]

for (let i = 0; i < codecs.length; i++) {
  test.describe(codecs[i].name, () => {
    for (const { arraySize, iterations } of configurations) {
      test(`size: ${arraySize}, iterations: ${iterations}`, async ({ page }, testInfo) => {
        await page.goto('/?test');
        const result = await page.evaluate(
          ([codec, arraySize, iterations]) => (window as any).performTest(codec, arraySize, iterations),
          [i, arraySize, iterations]
        );
        expect(result.equal).toBe(true);

        testInfo.attach('stats', {
          body: JSON.stringify({ codec: codecs[i].name, case: `10**${Math.log10(arraySize)} x ${iterations}`, ...result }), 
          contentType: 'application/json'}
        )
      });    
    }  
  })
}

test.describe('basic cases', () => {
  const equalityCases = [
    null,
    1, 
    0, 
    true,
    false,
    { foo: 'bar' },
    [1, 2, 3, 4, 5],
    { foo: { bar: 'baz', quux: [0, 4, 1] } }
  ]
  for (const content of equalityCases) {
    test(`pack(unpack(${JSON.stringify(content)})) === ${JSON.stringify(content)}`, () => {
      expect(unpackJson(packJson(content))).toStrictEqual(content)
    });
  }

  const rowCases = [
    [],
    [{ id: 'foo', hidden: 1 }],
    [
      { id: 'foo', hidden: 1 },
      { id: 'bar', hidden: 0 }
    ],
  ];

  for (const content of rowCases) {
    const packOptions: PackOptions = {
      method: PackMethod.Row,
      columns: { id: JsonType.String, hidden: JsonType.Number }
    };
    test(`row pack(unpack(${JSON.stringify(content)})) === ${JSON.stringify(content)}`, () => {
      expect(unpackJson(packJson(content, packOptions))).toStrictEqual(content)
    });
  }

  const columnCases = [
    { id: [], hidden: [] },
    { id: ['foo'], hidden: [1] },
    { id: ['foo', 'bar'], hidden: [1, 0] }
  ];

  for (const content of columnCases) {
    const packOptions: PackOptions = {
      method: PackMethod.Columnar,
      columns: { id: JsonType.String, hidden: JsonType.Number }
    };
    test(`col pack(unpack(${JSON.stringify(content)})) === ${JSON.stringify(content)}`, () => {
      expect(unpackJson(packJson(content, packOptions))).toStrictEqual(content)
    });
  }

  const versions = [1];

  const serializeCases = [
    { foo: 'bar' },
    [1, 2, 3, 4, 5],
    { foo: { bar: 'baz', quux: [0, 4, 1] } },
    [
      { id: 'foobarbazz', hidden: true},
      { id: 'blah-blah-blah', hidden: false },
      { id: '234029384203', hidden: true },
    ]
  ]
  for (const version of versions) {
    for (let i = 0; i < serializeCases.length; i++) {
      const caseData = serializeCases[i];
      test(`unpack of ${i} v${version} is stable`, () => {
        const caseSnap = `./tests/snaps/${version}-${i}.blob`;
        // if (!existsSync(caseSnap)) {
        //   writeFileSync(caseSnap, new Buffer(packJson(caseData)));
        // }

        const blob = readFileSync(caseSnap);
        expect(unpackJson(blob)).toStrictEqual(caseData);
        expect(new Uint8Array(packJson(caseData))).toStrictEqual(new Uint8Array(blob));
      });    
    }
  }

  test('boolean coercion in Row and Columnar modes matches canonical booleans', () => {
    const rawValues: any[] = ['false', 2, {}, '', 0, null, undefined, true, false];
    const expectedBools = [true, true, true, false, false, false, false, true, false];
    const columns = { flag: JsonType.Boolean };
    const cases = [
      {
        method: PackMethod.Row,
        input: rawValues.map((flag) => ({ flag })),
        canonical: expectedBools.map((flag) => ({ flag })),
      },
      { method: PackMethod.Columnar, input: { flag: rawValues }, canonical: { flag: expectedBools } },
    ];

    for (const { method, input, canonical } of cases) {
      const packed = packJson(input, { method, columns });
      expect(new Uint8Array(packed)).toStrictEqual(new Uint8Array(packJson(canonical, { method, columns })));
      expect(unpackJson(packed)).toStrictEqual(canonical);
    }
  });

  test('Row and Columnar wire compatibility with v1.1.4 snapshots', () => {
    const rowData = [
      { id: '70030076118167598', score: 1.5, show: true },
      { id: '70030076118167599', score: -0, show: false },
      { id: 'Горьковская-42', score: Infinity, show: true },
      { id: 'Ветеранов-0', score: -Infinity, show: false },
    ];
    const colData = {
      id: rowData.map((row) => row.id),
      score: rowData.map((row) => row.score),
      show: rowData.map((row) => row.show),
    };
    const columns = { id: JsonType.String, score: JsonType.Number, show: JsonType.Boolean };
    const cases = [
      { snap: './tests/snaps/1-row.blob', data: rowData, method: PackMethod.Row },
      { snap: './tests/snaps/1-columnar.blob', data: colData, method: PackMethod.Columnar },
    ];

    // toStrictEqual compares numbers with Object.is, so -0 and NaN are checked exactly
    for (const { snap, data, method } of cases) {
      const blob = readFileSync(snap);
      expect(unpackJson(blob)).toStrictEqual(data);
      expect(new Uint8Array(packJson(data, { method, columns }))).toStrictEqual(new Uint8Array(blob));
    }
    expect(unpackJson(readFileSync('./tests/snaps/1-row.blob'), { method: UnpackMethod.Columnar })).toStrictEqual(colData);
  });

  test('NaN round-trip and v1.1.4 NaN payload decoding', () => {
    const data = [{ id: 'x', v: NaN }];
    const packed = packJson(data, {
      method: PackMethod.Row,
      columns: { id: JsonType.String, v: JsonType.Number },
    });
    // Exact bytes produced by @2gis/json2pbf@1.1.4 (ieee754 NaN payload) for the same data
    const legacyNanBytes = new Uint8Array([
      0, 0, 3, 1, 1, 0, 0, 0, 2, 2, 105, 100, 3, 1, 118, 2, 1, 120, 1, 0, 0, 0, 0, 0, 240, 127,
    ]);

    expect(unpackJson(packed)).toStrictEqual(data);
    expect(unpackJson(legacyNanBytes)).toStrictEqual(data);
  });

  test('unpackJson decodes non-zero byteOffset Uint8Array subarrays', () => {
    const cases: Array<{ data: any; opts?: PackOptions }> = [
      { data: { foo: ['bar', 'Горьковская'], n: 3.14 } },
      {
        data: [{ id: '70030076118167598', v: 12.5 }],
        opts: { method: PackMethod.Row, columns: { id: JsonType.String, v: JsonType.Number } },
      },
      {
        data: { id: ['a', 'b'], v: [1, 2] },
        opts: { method: PackMethod.Columnar, columns: { id: JsonType.String, v: JsonType.Number } },
      },
    ];

    for (const { data, opts } of cases) {
      const packed = new Uint8Array(packJson(data, opts));
      const offset = 13;
      const padded = new Uint8Array(offset + packed.byteLength + 7);
      padded.fill(0xaa);
      padded.set(packed, offset);
      const view = padded.subarray(offset, offset + packed.byteLength);
      expect(view.byteOffset).toBe(offset);
      expect(unpackJson(view)).toStrictEqual(data);
    }
  });

  test('packJson with injected Buffer-backed PbfWriter returns exact-length ArrayBuffer', () => {
    const writer = new PbfWriter(Buffer.allocUnsafe(1024));
    const data = { foo: 'bar', nums: [1, 2, 3] };
    const packed = packJson(data, { pbf: writer });
    expect(packed.byteLength).toBe(writer.pos);
    expect(new Uint8Array(packed)).toStrictEqual(new Uint8Array(packJson(data)));
    expect(unpackJson(packed)).toStrictEqual(data);
  });

  test('dist artifacts bundle pbf and decode a v1.1.4 snapshot', () => {
    for (const file of ['dist/lib.js', 'dist/lib.mjs', 'dist/json2pbf.d.ts']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/from ['"]pbf['"]|require\(['"]pbf['"]\)/);
    }

    const blob = readFileSync('./tests/snaps/1-row.blob');
    const expected = unpackJson(blob);
    for (const file of ['lib.js', 'lib.mjs']) {
      const dist = require(`../dist/${file}`);
      expect(dist.unpackJson(blob)).toStrictEqual(expected);
    }
  });

  test('long strings (>=128 B), supplementary Unicode (U+20000), and multi-byte varint keys', () => {
    const data: Record<string, string> = {
      longAscii: 'a'.repeat(200),
      extB: '𠀀',
    };
    for (let i = 0; i < 20; i++) {
      data[`key_${i}`] = `val_${i}`;
    }
    const packed = packJson(data);
    // Verify U+20000 is encoded as valid 4-byte UTF-8 (f0 a0 80 80), not corrupted as in pbf@3
    expect(Buffer.from(packed).includes(Buffer.from([0xf0, 0xa0, 0x80, 0x80]))).toBe(true);
    expect(unpackJson(packed)).toStrictEqual(data);
  });
});