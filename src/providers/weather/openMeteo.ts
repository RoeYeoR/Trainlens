import * as z from "zod";
import { config } from "../../config.js";
import { fetchWithRetry } from "../../lib/http.js";
import { isoDate } from "../../lib/util.js";

const HourlyResponse = z.object({
  hourly: z.object({
    time: z.array(z.string()),
    temperature_2m: z.array(z.number().nullable()),
    precipitation: z.array(z.number().nullable()),
    wind_speed_10m: z.array(z.number().nullable()),
  }),
});

export interface WeatherAt {
  tempC: number;
  windKph: number;
  precipMm: number;
}

/**
 * Weather for the hour an activity started (Open-Meteo, no auth).
 * Recent dates come from the forecast API, older ones from the historical archive.
 */
export async function weatherAt(lat: number, lon: number, startIso: string): Promise<WeatherAt | undefined> {
  const day = isoDate(startIso);
  const ageDays = (Date.now() - Date.parse(startIso)) / 86_400_000;
  const base = ageDays > 80 ? config.weather.archiveBase : config.weather.forecastBase;
  const url = new URL(`${base}/${ageDays > 80 ? "archive" : "forecast"}`);
  url.search = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    hourly: "temperature_2m,precipitation,wind_speed_10m",
    start_date: day,
    end_date: day,
    timezone: "UTC",
  }).toString();

  const res = await fetchWithRetry(url.toString(), {}, { retries: 2, timeoutMs: 5_000 });
  const data = HourlyResponse.parse(await res.json());
  const hour = startIso.slice(0, 13) + ":00"; // "2026-12-01T07:00"
  const i = data.hourly.time.indexOf(hour);
  if (i < 0) return undefined;
  const t = data.hourly.temperature_2m[i];
  if (t == null) return undefined;
  return {
    tempC: t,
    windKph: data.hourly.wind_speed_10m[i] ?? 0,
    precipMm: data.hourly.precipitation[i] ?? 0,
  };
}
