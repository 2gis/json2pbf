import { test, expect } from '@playwright/test';
import { codecs } from '../demo/config';
import { JsonType, packJson, PackMethod, PackOptions, unpackJson } from 'src/json2pbf';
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
      });    
    }
  }

  test('boolean coercion in Row and Columnar modes matches canonical booleans', () => {
    const rawValues: any[] = ['false', 2, {}, '', 0, null, undefined, true, false];
    const expectedBools = [true, true, true, false, false, false, false, true, false];

    const rowInput = rawValues.map((flag, i) => ({ id: String(i), flag }));
    const rowCanonical = expectedBools.map((flag, i) => ({ id: String(i), flag }));
    const rowOpts: PackOptions = {
      method: PackMethod.Row,
      columns: { id: JsonType.String, flag: JsonType.Boolean },
    };
    const rowPacked = packJson(rowInput, rowOpts);
    const rowCanonicalPacked = packJson(rowCanonical, rowOpts);
    expect(new Uint8Array(rowPacked)).toStrictEqual(new Uint8Array(rowCanonicalPacked));
    expect(unpackJson(rowPacked)).toStrictEqual(rowCanonical);

    const colInput = { id: rawValues.map((_, i) => String(i)), flag: rawValues };
    const colCanonical = { id: expectedBools.map((_, i) => String(i)), flag: expectedBools };
    const colOpts: PackOptions = {
      method: PackMethod.Columnar,
      columns: { id: JsonType.String, flag: JsonType.Boolean },
    };
    const colPacked = packJson(colInput, colOpts);
    const colCanonicalPacked = packJson(colCanonical, colOpts);
    expect(new Uint8Array(colPacked)).toStrictEqual(new Uint8Array(colCanonicalPacked));
    expect(unpackJson(colPacked)).toStrictEqual(colCanonical);
  });

  test('Row and Columnar wire compatibility with v1.1.4 snapshots', () => {
    const rowData = [
      { id: '70030076118167598', score: 1.5, show: true },
      { id: '70030076118167599', score: -0, show: false },
      { id: 'Горьковская-42', score: Infinity, show: true },
      { id: 'Ветеранов-0', score: -Infinity, show: false },
    ];
    const rowOpts: PackOptions = {
      method: PackMethod.Row,
      columns: { id: JsonType.String, score: JsonType.Number, show: JsonType.Boolean },
    };
    const rowSnap = readFileSync('./tests/snaps/1-4.blob');
    const rowUnpacked = unpackJson(rowSnap);
    expect(rowUnpacked).toStrictEqual(rowData);
    expect(Object.is(rowUnpacked[1].score, -0)).toBe(true);
    expect(new Uint8Array(packJson(rowData, rowOpts))).toStrictEqual(new Uint8Array(rowSnap));

    const colData = {
      id: ['70030076118167598', '70030076118167599', 'Горьковская-42', 'Ветеранов-0'],
      score: [1.5, -0, Infinity, -Infinity],
      show: [true, false, true, false],
    };
    const colOpts: PackOptions = {
      method: PackMethod.Columnar,
      columns: { id: JsonType.String, score: JsonType.Number, show: JsonType.Boolean },
    };
    const colSnap = readFileSync('./tests/snaps/1-5.blob');
    const colUnpacked = unpackJson(colSnap);
    expect(colUnpacked).toStrictEqual(colData);
    expect(Object.is(colUnpacked.score[1], -0)).toBe(true);
    expect(new Uint8Array(packJson(colData, colOpts))).toStrictEqual(new Uint8Array(colSnap));
  });

  test('NaN round-trip and v1.1.4 NaN payload decoding', () => {
    const rowOpts: PackOptions = {
      method: PackMethod.Row,
      columns: { id: JsonType.String, v: JsonType.Number },
    };
    const unpacked = unpackJson(packJson([{ id: 'x', v: NaN }, { id: 'y', v: 42 }], rowOpts));
    expect(Number.isNaN(unpacked[0].v)).toBe(true);
    expect(unpacked[1].v).toBe(42);

    // Exact bytes produced by @2gis/json2pbf@1.1.4 (ieee754 NaN payload) for [{ id: 'x', v: NaN }]
    const legacyNanBytes = new Uint8Array([
      0, 0, 3, 1, 1, 0, 0, 0, 2, 2, 105, 100, 3, 1, 118, 2, 1, 120, 1, 0, 0, 0, 0, 0, 240, 127,
    ]);
    const legacyUnpacked = unpackJson(legacyNanBytes);
    expect(legacyUnpacked).toHaveLength(1);
    expect(legacyUnpacked[0].id).toBe('x');
    expect(Number.isNaN(legacyUnpacked[0].v)).toBe(true);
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
    for (const buf of [Buffer.allocUnsafe(64), Buffer.alloc(1024)]) {
      const writer = new PbfWriter(buf);
      const data = { foo: 'bar', nums: [1, 2, 3] };
      const packed = packJson(data, { pbf: writer });
      expect(packed.byteLength).toBe(writer.pos);
      expect(unpackJson(packed)).toStrictEqual(data);
    }
  });
});