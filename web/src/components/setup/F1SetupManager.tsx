import { useEffect, useRef, useState } from 'react';
import {
  SETUP_FIELDS, SETUP_FIELD_DEFS, SETUP_META, TEAM_PROFILES, TRACKS,
  getCompatibilityScore, getDbKey, getSetupFeel, getSetupTags, getTrackCatalog, getTrackOption,
  type SetupKey, type SetupValues, type TrackGuide,
} from './catalog';
import styles from './F1SetupManager.module.css';

interface F1SetupManagerProps {
  onBack?: () => void;
  initialTrack?: string;
}

function TrackNotes({ guide }: { guide: TrackGuide }) {
  return (
    <section className={styles.notes} aria-label="Circuit notes">
      <h2>Weekend notes</h2>
      <p>{guide.notes}</p>
      <dl>
        <div><dt>Tyre life · 50% race</dt><dd>Soft {guide.softLife} · Medium {guide.medLife} · Hard {guide.hardLife}</dd></div>
        <div><dt>Pit window · 50% race</dt><dd>{guide.pitWindow50}</dd></div>
        <div><dt>Strategy</dt><dd>{guide.strategy}</dd></div>
        <div><dt>Quali fuel</dt><dd>{guide.qualiFuel || 'Unavailable'}</dd></div>
        <div><dt>ERS trigger</dt><dd>{guide.ersEnable || 'Unavailable'}</dd></div>
      </dl>
    </section>
  );
}

function Values({ setup, reference, label, other }: {
  setup: SetupValues;
  reference?: SetupValues;
  label: string;
  other?: string;
}) {
  return (
    <table className={styles.values} aria-label="Setup values">
      <thead>
        <tr><th scope="col">Setting</th><th scope="col">{label}</th>{reference && <th scope="col">{other}</th>}</tr>
      </thead>
      <tbody>
        {SETUP_FIELDS.map(({ k, l }) => {
          const { min, max } = SETUP_FIELD_DEFS[k];
          const percent = Math.max(0, Math.min(100, ((setup[k] - min) / (max - min)) * 100));
          const different = reference && reference[k] !== setup[k];
          return (
            <tr key={k}>
              <th scope="row">{l}</th>
              <td>
                <div className={styles.number}>
                  {!reference && <span aria-hidden="true" className={styles.meter}><i style={{ width: `${percent}%` }} /></span>}
                  {setup[k]}
                </div>
              </td>
              {reference && <td className={different ? styles.difference : undefined}>{reference[k]}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const groups = ['All', 'Istvan Puki', 'Brendon Leigh'];

export function F1SetupManager({ onBack, initialTrack }: F1SetupManagerProps) {
  const back = useRef<HTMLButtonElement>(null);
  const [track, setTrack] = useState(() => getTrackOption(initialTrack)?.name ?? TRACKS[0].name);
  const [wet, setWet] = useState(false);
  const [group, setGroup] = useState(groups[0]);
  const [teamName, setTeamName] = useState('');
  const [key, setKey] = useState<SetupKey>();
  const [comparison, setComparison] = useState('');
  const catalog = getTrackCatalog(track);
  const team = TEAM_PROFILES.find(profile => profile.name === teamName);

  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);

  // The general wet presets are aliases. List the original only once.
  const available = SETUP_META.filter(meta => !meta.dbKey && meta.rain === wet && catalog?.[getDbKey(meta)]);
  const visible = available.filter(meta => group === groups[0] || meta.group === group);
  const selected = visible.find(meta => meta.key === key) ?? visible[0];
  const compare = available.find(meta => meta.key === comparison && meta !== selected);
  const current = selected && catalog?.[getDbKey(selected)];
  const reference = compare && catalog?.[getDbKey(compare)];
  const choose = (next: SetupKey) => {
    if (next === comparison) setComparison(selected?.key ?? '');
    setKey(next);
  };

  return (
    <main className={styles.root} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) onBack?.();
    }}>
      <header className={styles.top}>
        <div className={styles.row}>
          {onBack && <button type="button" ref={back} onClick={onBack}>← Back</button>}
          <h1>Setup Manager</h1>
          <span className={styles.edition}>F1 25</span>
        </div>
      </header>
      <div className={styles.body}>
        <div className={styles.filters}>
          <label>Track
            <select value={track} onChange={event => setTrack(event.target.value)}>
              {TRACKS.map(item => (
                <option key={item.name} value={item.name}>R{item.round} · {item.name}{item.sprint ? ' · Sprint' : ''}</option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>Conditions</legend>
            <div className={styles.weather}>
              {['Dry', 'Wet'].map((title, i) => (
                <button key={title} type="button" aria-pressed={wet === Boolean(i)} onClick={() => {
                  if (wet === Boolean(i)) return;
                  setWet(Boolean(i));
                  setGroup(groups[0]);
                  setComparison('');
                  setKey(undefined);
                }}>{title}</button>
              ))}
            </div>
          </fieldset>
          <label>Team
            <select value={teamName} onChange={event => setTeamName(event.target.value)}>
              <option value="">Any team</option>
              {TEAM_PROFILES.map(profile => <option key={profile.name}>{profile.name}</option>)}
            </select>
          </label>
        </div>

        <div className={styles.layout}>
          <section className={styles.options} aria-label="Available setups">
            <div className={styles.sources}>
              <label>Source
                <select value={group} onChange={event => { setGroup(event.target.value); setComparison(''); }}>
                  {groups.map(name => <option key={name}>{name}</option>)}
                </select>
              </label>
              {selected && (
                <label className={styles.compact}>Setup
                  <select value={selected.key} onChange={event => choose(event.target.value as SetupKey)}>
                    {visible.map(meta => <option key={meta.key} value={meta.key}>{meta.label}</option>)}
                  </select>
                </label>
              )}
            </div>
            <div className={styles.list}>
              {visible.map(meta => (
                <button type="button" key={meta.key} aria-pressed={selected === meta} onClick={() => choose(meta.key)}>
                  <strong>{meta.label}</strong><span>{meta.desc}</span>
                </button>
              ))}
            </div>
          </section>

          {selected && current ? (
            <article className={styles.detail} aria-label="Selected setup">
              <div className={styles.title}>
                <div aria-live="polite">
                  <p>{track} · {wet ? 'Wet' : 'Dry'} · {selected.who}</p>
                  <h2>{selected.label}</h2>
                </div>
                <label>Compare with
                  <select value={compare?.key ?? ''} onChange={event => setComparison(event.target.value)}>
                    <option value="">None</option>
                    {available.filter(meta => meta !== selected).map(meta => (
                      <option key={meta.key} value={meta.key}>{meta.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <p>{getSetupFeel(current)}</p>
              {current.note && <p>{current.note}</p>}
              <p className={styles.tags}>{getSetupTags(current).map(tag => tag.label).join(' · ')}</p>
              {team && (
                <p className={styles.fit}>
                  {team.name} · Estimated fit {getCompatibilityScore(current, team)}/100
                  {reference && ` · ${compare?.label} ${getCompatibilityScore(reference, team)}/100`}
                </p>
              )}
              <Values setup={current} reference={reference} label={selected.label} other={compare?.label} />
            </article>
          ) : <p role="status">No setups match these filters. Try another source or track.</p>}
          {catalog && <TrackNotes guide={catalog.track} />}
        </div>
      </div>
    </main>
  );
}
