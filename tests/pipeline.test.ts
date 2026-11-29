import { describe, expect, it } from 'vitest';
import { parseCityPopulation } from '../pipeline/steps/census';
import { rangeGaps } from '../pipeline/steps/verify';
import { gameClass, names, onewayOf, poiCategory } from '../pipeline/steps/osm-features';
import { normBn, parseDmtclStations } from '../pipeline/steps/metro';
import { median } from '../pipeline/steps/completeness';
import { parseJsObjectLiteral } from '../pipeline/lib/geo';

const thanaRow = (code: string, en: string, bn: string, pop: string) =>
  `<tr class="rname" itemscope="" itemtype="http://schema.org/AdministrativeArea" onclick="javascript:sym('${code}')"><td class="rname" id="i${code}" data-wd="Q1"><a href="#"><span itemprop="name">${en}</span></a> (<span itemprop="name">${bn}</span>)</td><td class="rstatus">City District</td><td class="rpop">${pop}</td><td class="sc"></td></tr>`;
const wardRow = (code: string, name: string, pop: string) =>
  `<tr itemscope="" itemtype="http://schema.org/AdministrativeArea" onclick="javascript:sym('${code}')"><td class="rname" id="i${code}" data-wd="Q2"><a href="#"><span itemprop="name">${name}</span></a></td><td class="rstatus">Ward</td><td class="rpop">${pop}</td><td class="sc"></td></tr>`;

describe('census parser', () => {
  const html = `var popDate = 'C 2022-06-14'; 1,300 Population [2022]` +
    thanaRow('2625002', 'Adabor', 'আদাবর থানা', '1,000') + wardRow('2625002030', 'Dhaka North Ward No. 30', '700') + wardRow('2625002033', 'Dhaka North Ward No. 33 (Part)', '300') +
    thanaRow('2625008', 'Cantonment', 'ক্যান্টনমেন্ট থানা', '300') + wardRow('2625008098', 'Dhaka North Ward No. 98', '300');
  const r = parseCityPopulation(html, 'DNCC');
  it('reads thanas, Bangla names without "থানা", wards and parts', () => {
    expect(r.date).toBe('2022-06-14');
    expect(r.total).toBe(1300);
    expect(r.thanas.map((t) => t.name)).toEqual(['Adabor', 'Cantonment']);
    expect(r.thanas[0].nameBn).toBe('আদাবর');
    expect(r.thanas[0].wards).toEqual([
      expect.objectContaining({ ward: 30, part: false, pop: 700 }),
      expect.objectContaining({ ward: 33, part: true, pop: 300 }),
    ]);
  });
});

describe('verification helpers', () => {
  it('finds missing, extra and duplicate ward numbers', () => {
    expect(rangeGaps([1, 2, 3], 3)).toEqual({ missing: [], extra: [], dupes: [] });
    expect(rangeGaps([1, 3, 3, 76], 75).missing.length).toBe(73);
    expect(rangeGaps([1, 3, 3, 76], 75).extra).toEqual([76]);
    expect(rangeGaps([1, 3, 3, 76], 75).dupes).toEqual([3]);
  });
  it('median ignores NaN', () => {
    expect(median([3, NaN, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});

describe('OSM road semantics', () => {
  it('maps highway classes to game classes', () => {
    expect(gameClass({ highway: 'trunk' })).toBe('arterial');
    expect(gameClass({ highway: 'primary_link' })).toBe('arterial');
    expect(gameClass({ highway: 'tertiary' })).toBe('main');
    expect(gameClass({ highway: 'residential' })).toBe('street');
    expect(gameClass({ highway: 'living_street' })).toBe('goli');
    expect(gameClass({ highway: 'service' })).toBe('goli');
    expect(gameClass({ highway: 'construction' })).toBe('none');
  });
  it('normalises oneway', () => {
    expect(onewayOf({ highway: 'primary', oneway: 'yes' })).toBe(1);
    expect(onewayOf({ highway: 'primary', oneway: '-1' })).toBe(-1);
    expect(onewayOf({ highway: 'primary', junction: 'roundabout' })).toBe(1);
    expect(onewayOf({ highway: 'motorway' })).toBe(1);
    expect(onewayOf({ highway: 'motorway', oneway: 'no' })).toBe(0);
    expect(onewayOf({ highway: 'residential' })).toBe(0);
  });
  it('splits Bangla / English names without guessing', () => {
    expect(names({ name: 'মিরপুর রোড' })).toEqual({ name: 'মিরপুর রোড', name_bn: 'মিরপুর রোড', name_en: null });
    expect(names({ name: 'Mirpur Road', 'name:bn': 'মিরপুর রোড' })).toEqual({ name: 'Mirpur Road', name_bn: 'মিরপুর রোড', name_en: 'Mirpur Road' });
    expect(names({})).toEqual({ name: null, name_bn: null, name_en: null });
  });
  it('categorises POIs', () => {
    expect(poiCategory({ amenity: 'restaurant' })).toBe('food');
    expect(poiCategory({ amenity: 'hospital' })).toBe('hospital');
    expect(poiCategory({ shop: 'mall' })).toBe('market');
    expect(poiCategory({ highway: 'bus_stop' })).toBeNull();
  });
});

describe('metro / Bangla text', () => {
  it('treats precomposed and decomposed nukta letters as equal', () => {
    const pre: string = 'কাজীপাড়া'; // ড় as one code point (escaped so editors cannot normalise it)
    const dec: string = 'কাজীপাড়া'; // ড + nukta
    expect(pre === dec).toBe(false);
    expect(normBn(pre)).toBe(normBn(dec));
    expect(normBn('মিরপুর-১০')).toBe(normBn('মিরপুর ১০'));
  });
  it('parses the DMTCL station table', () => {
    const html = '<table><tr><td>ক্রম</td><td>স্টেশনের নাম</td></tr><tr><td>০১</td><td>উত্তরা উত্তর</td><td>০২</td><td>উত্তরা সেন্টার</td></tr><tr><td>১৭</td><td>কমলাপুর</td><td></td></tr></table>';
    expect(parseDmtclStations(html)).toEqual([
      { seq: 1, bn: 'উত্তরা উত্তর' }, { seq: 2, bn: 'উত্তরা সেন্টার' }, { seq: 17, bn: 'কমলাপুর' },
    ]);
  });
  it('parses JS object-literal GeoJSON (DGHS layers)', () => {
    expect(parseJsObjectLiteral('var x={type: "FeatureCollection", features: [{type: "Feature", properties: {ward_no: "Ward-1",},},],};'))
      .toEqual({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { ward_no: 'Ward-1' } }] });
  });
});
