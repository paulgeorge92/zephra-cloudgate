'use client';

import { Cloud } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { DashboardWeather } from '@shared/types';
import { getWeather } from '@/lib/api';

const settingsUrl = '/settings?tab=general#weather-location';

function weatherIcon(code: number) {
  if (code === 0) return '☀️';
  if (code < 4) return '⛅';
  if (code < 50) return '🌫️';
  if (code >= 95) return '⛈️';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '❄️';
  return '🌧️';
}

function reading(value: number | null, decimals: number, unit = '') {
  return value === null ? '—' : `${value.toFixed(decimals)}${unit}`;
}

export default function WeatherWidget() {
  const [weather, setWeather] = useState<DashboardWeather | null>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getWeather(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setWeather(data.success ? data.result ?? null : null);
    }).catch(() => { if (!controller.signal.aborted) setWeather(null); });
    return () => controller.abort();
  }, [attempt]);

  return <section aria-label="Weather" className="glass-panel min-w-0 max-w-full space-y-2 px-4 py-3 sm:px-5">
    {weather?.status === 'current' || weather?.status === 'stale' ? <>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="shrink-0 text-2xl">{weatherIcon(weather.weather.weatherCode)}</span>
          <div className="min-w-0">
            <p className="text-xl font-bold text-white">{reading(weather.weather.temperature, 0, '°C')}</p>
            <p className="break-words text-xs font-medium text-slate-300">{weather.location.name}</p>
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <div><dt className="text-slate-400">Feels like</dt><dd className="text-white">{reading(weather.weather.feelsLike, 0, '°C')}</dd></div>
          <div><dt className="text-slate-400">UV</dt><dd className="text-white">{reading(weather.weather.uvIndex, 1)}</dd></div>
          <div><dt className="text-slate-400">Humidity</dt><dd className="text-white">{reading(weather.weather.humidity, 0, '%')}</dd></div>
        </dl>
      </div>
      {weather.status === 'stale' && <p className="text-xs text-amber-300">
        Last available reading{' '}
        <time dateTime={weather.weather.observedAt}>{new Intl.DateTimeFormat(undefined, {
          dateStyle: 'medium', timeStyle: 'short', timeZone: weather.location.timezone ?? undefined,
        }).format(new Date(weather.weather.observedAt))}</time>
      </p>}
      <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" className="block text-xs text-slate-400 hover:text-slate-200 hover:underline">Weather by Open-Meteo</a>
    </> : <div className="flex flex-wrap items-center gap-2.5 text-sm text-slate-300">
      <Cloud className="size-5 shrink-0 text-sky-400" aria-hidden="true" />
      {weather === undefined ? <span role="status">Loading weather…</span> : weather?.status === 'unconfigured'
        ? <Link href={settingsUrl} className="text-orange-300 underline-offset-4 hover:underline">Choose a weather location</Link>
        : <>
          <span>{weather?.status === 'unavailable' ? `Weather unavailable for ${weather.location.name}` : 'Weather unavailable'}</span>
          <button type="button" className="text-orange-300 underline-offset-4 hover:underline" onClick={() => {
            setWeather(undefined);
            setAttempt(value => value + 1);
          }}>Try again</button>
        </>}
    </div>}
  </section>;
}
