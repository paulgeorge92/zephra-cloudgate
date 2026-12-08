'use client';

import { Combobox } from '@base-ui/react/combobox';
import { Check, MapPin, Save, Search } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { isAxiosError } from 'axios';
import type { WeatherLocation } from '@shared/types';
import { getWeatherLocation, saveWeatherLocation, searchWeatherLocations } from '@/lib/api';
import { toast } from '@/lib/toast';
import { SettingsCardHeader, SettingsResource, settingsCard } from './SettingsCard';

function locationRegion(place: WeatherLocation) {
  return [place.region === place.name ? null : place.region, place.country ?? place.countryCode].filter(Boolean).join(', ');
}

function locationLabel(place: WeatherLocation) {
  return [place.name, locationRegion(place)].filter(Boolean).join(', ');
}

export default function WeatherLocationSettings({ active }: { active: boolean }) {
  return <section id="weather-location" aria-labelledby="weather-location-heading" className={`${settingsCard} scroll-mt-24 lg:col-span-2`}>
    <SettingsCardHeader id="weather-location-heading" title="Weather location" icon={MapPin} accent="border-sky-400/20 bg-sky-400/10 text-sky-300" />
    <SettingsResource load={getWeatherLocation} subject="the weather location">
      {location => <WeatherLocationForm initial={location} active={active} />}
    </SettingsResource>
  </section>;
}

type CitySearch = { term: string; cities: WeatherLocation[]; error?: string };

function WeatherLocationForm({ initial, active }: { initial: WeatherLocation | null; active: boolean }) {
  const [saved, setSaved] = useState(initial);
  const [selected, setSelected] = useState(initial);
  const [input, setInput] = useState(initial ? locationLabel(initial) : '');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<CitySearch>();
  const selectedLabel = selected ? locationLabel(selected) : '';
  const term = input.trim();
  const needsSearch = active && open && term.length >= 3 && term !== selectedLabel;
  const current = needsSearch && results?.term === term ? results : null;
  const canSave = selected && input === selectedLabel && selected.id !== saved?.id;
  if (!active && open) setOpen(false);

  useEffect(() => {
    if (!needsSearch) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await searchWeatherLocations(term, controller.signal);
        if (!data.success || !Array.isArray(data.result)) throw new Error('City search unavailable.');
        if (!controller.signal.aborted) setResults({ term, cities: data.result });
      } catch (error) {
        if (controller.signal.aborted) return;
        const limited = isAxiosError(error) && error.response?.status === 429;
        setResults({ term, cities: [], error: limited ? 'City search is rate-limited. Try again shortly.' : 'City search is unavailable. Try again shortly.' });
      }
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [needsSearch, term]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canSave || busy) return;
    setBusy(true);
    try {
      const { data } = await saveWeatherLocation(selected.id);
      if (!data.success || !data.result) throw new Error(data.message || 'CloudGate could not save the weather location.');
      setSaved(data.result);
      setSelected(data.result);
      setInput(locationLabel(data.result));
      toast.success(`Weather location saved for ${data.result.name}.`);
    } catch (error) {
      toast.failure(error, 'CloudGate could not save the weather location.');
    } finally {
      setBusy(false);
    }
  }

  const emptyMessage = term.length < 3 ? 'Enter at least three characters.' : term === selectedLabel ? 'Type to search for a different city.' :
    current?.error ?? (current ? 'No cities found.' : 'Searching for cities…');

  return <form onSubmit={save} className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-5">
    <div className="min-w-0 flex-1">
      <Combobox.Root<WeatherLocation> items={current?.cities ?? []} filter={null} disabled={busy} modal={false}
        open={open} onOpenChange={setOpen} inputValue={input} value={selected} itemToStringLabel={locationLabel}
        isItemEqualToValue={(item, choice) => item.id === choice.id} onInputValueChange={(value, details) => {
          if (details.reason === 'input-change' || details.reason === 'input-clear') setInput(value);
        }} onValueChange={(value, details) => {
          if (details.reason !== 'item-press') return;
          setSelected(value);
          setInput(value ? locationLabel(value) : '');
        }}>
        <label htmlFor="weather-city" className="mb-1.5 block text-sm font-medium text-white">City</label>
        <div className="relative max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <Combobox.Input id="weather-city" placeholder="Search for a city" autoComplete="off" aria-describedby="weather-city-help"
            maxLength={100} className="input-glass pl-10" />
        </div>
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={5} align="start" className="z-40 w-[var(--anchor-width)] max-w-[calc(100vw-2rem)]">
            <Combobox.Popup className="glass-panel overflow-hidden border-orange-400/20 bg-black/95 p-1 shadow-xl">
              <Combobox.Empty className="px-3 py-2 text-sm text-slate-400 empty:hidden">{emptyMessage}</Combobox.Empty>
              <Combobox.List className="max-h-56 overflow-y-auto overscroll-contain empty:hidden">
                {(place: WeatherLocation) => <Combobox.Item key={place.id} value={place}
                  className="flex cursor-default items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-200 data-[highlighted]:bg-orange-500/15 data-[highlighted]:text-white">
                  <span className="min-w-0">
                    <span className="block break-words font-medium">{place.name}</span>
                    {locationRegion(place) && <span className="block break-words text-xs text-slate-400">{locationRegion(place)}</span>}
                  </span>
                  <Combobox.ItemIndicator><Check className="size-4 text-orange-300" aria-hidden="true" /></Combobox.ItemIndicator>
                </Combobox.Item>}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
      <p id="weather-city-help" className="mt-2 text-xs text-slate-400">
        Sets the city shown on the dashboard. City data from <a className="underline underline-offset-2" href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a>.
      </p>
    </div>
    <div className="flex shrink-0 justify-end">
      <button type="submit" disabled={!canSave || busy} className="btn-orange text-sm disabled:opacity-50">
        <Save aria-hidden="true" className="size-4" /> {busy ? 'Saving…' : 'Save location'}
      </button>
    </div>
  </form>;
}
