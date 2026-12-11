// geodata.routes.test.ts -- pins how the geodata routes call geoBoundaries (axios)
//
// No real network: the default axios instance gets a fake adapter, so axios'
// own config merging and URL handling still run, but nothing leaves the box.

import axios from "axios";
import { app } from "../app";
import request from "supertest";

const { Geosubnationals } = require("../orm/geoSubnationals");
const disconnect = require("../orm/init").disconnect;

const COUNTRY = "ZZZ"; // not a real ISO code, so never collides with real rows
const GB_API = "https://www.geoboundaries.org/api/current/gbOpen";
const GJ_URL = "https://github.example/geoBoundaries-ZZZ-ADM1.geojson";
const SIMPLE_URL =
  "https://github.example/geoBoundaries-ZZZ-ADM1_simplified.geojson";

const features = [
  {
    type: "Feature",
    properties: { shapeName: "North Region" },
    geometry: null,
  },
  {
    type: "Feature",
    properties: { shapeName: "South Region" },
    geometry: null,
  },
];

let requested: { method: string; url: string }[] = [];
let failUrl: string | null = null;
const originalAdapter = axios.defaults.adapter;

const fakeAdapter = async (config: any) => {
  requested.push({ method: config.method, url: config.url });
  const respond = (status: number, data: any) => ({
    data,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: {},
    config,
    request: {},
  });
  if (config.url === failUrl) {
    const err: any = new Error("Request failed with status code 404");
    err.isAxiosError = true;
    err.config = config;
    err.response = respond(404, "not found");
    throw err;
  }
  if (config.url === `${GB_API}/${COUNTRY}/ADM1/`) {
    return respond(200, {
      gjDownloadURL: GJ_URL,
      simplifiedGeometryGeoJSON: SIMPLE_URL,
    });
  }
  if (config.url === GJ_URL || config.url === SIMPLE_URL) {
    return respond(200, { type: "FeatureCollection", features });
  }
  throw new Error(`unexpected URL in test: ${config.url}`);
};

beforeAll(() => {
  axios.defaults.adapter = fakeAdapter as any;
});

afterAll(async () => {
  axios.defaults.adapter = originalAdapter;
  await Geosubnationals.destroy({ where: { countryCode: COUNTRY } });
  await disconnect();
});

beforeEach(async () => {
  requested = [];
  failUrl = null;
  await Geosubnationals.destroy({ where: { countryCode: COUNTRY } });
});

it("subnational: fetches metadata then the full GeoJSON and filters by name", async () => {
  const res = await request(app)
    .get(`/api/geodata/subnational/${COUNTRY}/north%20region`)
    .expect(200);
  expect(res.body).toEqual([features[0]]);
  expect(requested).toEqual([
    { method: "get", url: `${GB_API}/${COUNTRY}/ADM1/` },
    { method: "get", url: GJ_URL },
  ]);
});

it("subnational: returns [] when no feature matches", async () => {
  const res = await request(app)
    .get(`/api/geodata/subnational/${COUNTRY}/Nowhere`)
    .expect(200);
  expect(res.body).toEqual([]);
});

it("subnational: upstream HTTP error becomes a 500", async () => {
  failUrl = `${GB_API}/${COUNTRY}/ADM1/`;
  await request(app)
    .get(`/api/geodata/subnational/${COUNTRY}/North%20Region`)
    .expect(500);
  expect(requested).toHaveLength(1);
});

it("country: cache miss fetches simplified GeoJSON and stores it", async () => {
  const res = await request(app)
    .get(`/api/geodata/country/${COUNTRY}`)
    .expect(200);
  expect(res.body).toEqual({ name: COUNTRY, geoData: features });
  expect(requested).toEqual([
    { method: "get", url: `${GB_API}/${COUNTRY}/ADM1/` },
    { method: "get", url: SIMPLE_URL },
  ]);
  const rows = await Geosubnationals.findAll({
    where: { countryCode: COUNTRY },
  });
  expect(rows).toHaveLength(1);
});

it("country: cache hit makes no HTTP request", async () => {
  await Geosubnationals.create({ countryCode: COUNTRY, data: features });
  const res = await request(app)
    .get(`/api/geodata/country/${COUNTRY}`)
    .expect(200);
  expect(res.body).toEqual({ name: COUNTRY, geoData: features });
  expect(requested).toEqual([]);
});

it("country: upstream HTTP error on the GeoJSON download becomes a 500", async () => {
  failUrl = SIMPLE_URL;
  await request(app).get(`/api/geodata/country/${COUNTRY}`).expect(500);
  expect(requested).toHaveLength(2);
});
