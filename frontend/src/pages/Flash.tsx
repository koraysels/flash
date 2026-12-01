import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getFlashSettings, saveFlashSettings, type FlashSettings, type FlashSettingsState } from '../lib/api'
import { Button, PageHeader, Panel } from '../components/ui/primitives'
import { Spinner } from '../components/ui/Spinner'

type NumberKey = Exclude<keyof FlashSettings, 'ticketsEnabled'>

const FIELDS: Array<{ key: NumberKey; label: string; unit: string }> = [
  { key: 'flashSpeed', label: 'Flitssnelheid', unit: '' },
  { key: 'flashLevel', label: 'Helderheid', unit: '' },
  { key: 'flashDuration', label: 'Flitsduur', unit: 's' },
  { key: 'cooldown', label: 'Minimum tussen flitsen', unit: 's' },
  { key: 'dedupWindow', label: 'Zelfde auto negeren', unit: 's' },
  { key: 'hlsLatency', label: 'Beeldvertraging', unit: 's' },
]

const TICKET_FIELDS: Array<{ key: NumberKey; label: string; unit: string }> = [
  { key: 'ticketMinOver', label: 'Pas printen vanaf', unit: 'km/u te snel' },
]

function AckStatus({ ack }: { ack: FlashSettingsState['ack'] }) {
  if (!ack) return <span className="text-stone-500">Wacht op bevestiging van Pi 2…</span>
  if (!ack.ok) return <span className="text-danger">✗ Geweigerd door Pi 2</span>
  return <span>✓ Toegepast door Pi 2 om {new Date(ack.appliedAt * 1000).toLocaleTimeString('nl-BE')}</span>
}

export default function Flash() {
  const queryClient = useQueryClient()
  const { data, error } = useQuery({ queryKey: ['flash-settings'], queryFn: getFlashSettings, refetchInterval: 3_000 })
  // Only edited fields live here; the rest follows the server.
  const [edits, setEdits] = useState<Partial<Record<keyof FlashSettings, string>>>({})
  const save = useMutation({
    mutationFn: saveFlashSettings,
    onSuccess: (state) => {
      queryClient.setQueryData(['flash-settings'], state)
      setEdits({})
    },
  })

  if (!data) {
    return error
      ? <div className="text-red-600 text-xs uppercase tracking-widest p-8">Flitsinstellingen laden mislukt</div>
      : <div className="flex items-center gap-2 text-stone-400 text-xs uppercase tracking-widest p-8"><Spinner /> Laden…</div>
  }

  const { settings, limits, ack } = data
  const value = (key: NumberKey) => edits[key] ?? String(settings[key])

  function fields(): FlashSettings {
    const next = { ...settings }
    for (const { key } of [...FIELDS, ...TICKET_FIELDS]) next[key] = Number(value(key))
    return next
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    save.mutate(fields())
  }

  return (
    <div className="max-w-xl">
      <PageHeader eyebrow="Flash · stroboscoop" title="Flits" />
      <Panel>
        <form onSubmit={submit} className="space-y-3">
          {FIELDS.map(({ key, label, unit }) => (
            <label key={key} className="flex items-center gap-3 text-xs">
              <span className="flex-1 uppercase tracking-widest">{label}</span>
              <input
                type="number"
                required
                min={limits[key].min}
                max={limits[key].max}
                step={limits[key].integer ? 1 : 'any'}
                value={value(key)}
                onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                className="w-24 border-2 border-black px-2 py-1 text-sm tabular-nums"
              />
              <span className="w-20 text-stone-400 tabular-nums">{limits[key].min}–{limits[key].max} {unit}</span>
            </label>
          ))}
          <div className="flex items-center gap-4 pt-2 text-xs">
            <Button type="submit" disabled={save.isPending || Object.keys(edits).length === 0}>
              {save.isPending ? 'Opslaan…' : 'Opslaan'}
            </Button>
            {save.isError ? <span className="text-danger">✗ Opslaan mislukt</span> : <AckStatus ack={ack} />}
          </div>
        </form>
      </Panel>

      <PageHeader eyebrow="Flash · kassabon" title="Tickets" />
      <Panel>
        <div className="space-y-3">
          <label className="flex items-center gap-3 text-xs">
            <span className="flex-1 uppercase tracking-widest">Tickets printen</span>
            <button
              type="button"
              onClick={() => save.mutate({ ...fields(), ticketsEnabled: !settings.ticketsEnabled })}
              disabled={save.isPending}
              className={`border-2 border-black px-3 py-1 text-sm uppercase tracking-widest ${
                settings.ticketsEnabled ? 'bg-black text-white' : ''
              }`}
            >
              {settings.ticketsEnabled ? 'Aan' : 'Uit'}
            </button>
          </label>
          {TICKET_FIELDS.map(({ key, label, unit }) => (
            <label key={key} className="flex items-center gap-3 text-xs">
              <span className="flex-1 uppercase tracking-widest">{label}</span>
              <input
                type="number"
                required
                min={limits[key].min}
                max={limits[key].max}
                step={limits[key].integer ? 1 : 'any'}
                value={value(key)}
                onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                className="w-24 border-2 border-black px-2 py-1 text-sm tabular-nums"
              />
              <span className="w-28 text-stone-400 tabular-nums">{unit}</span>
            </label>
          ))}
          <p className="text-xs text-stone-500">
            Printer hangt aan Pi 2. Staat dit aan, dan gaat er een foto mee met elke
            overtreding — zonder foto print de bon niet.
          </p>
        </div>
      </Panel>
    </div>
  )
}
