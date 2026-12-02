// Télécommande de scène : revenir à la balance, groupes en gros boutons,
// verrou contre les fausses manips, pause de la façade.
import { getLevel } from '../ui/words';
import React, { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { f, i } from '../osc/osc';
import { chColorOf, colorOf } from '../xair/smartName';
import { GROUP_COLORS } from './GroupsSheet';
import { Btn, Card, ScreenHeader, SEM } from '../ui/kit';
import { Current, current, safetyBackup, saveCurrentSession } from '../store/sessions';
import { SessionsScreen } from './SessionsScreen';
import { MIX_COLORS, MixChips } from './MixPicker';
import { useAnyTick } from '../ui/useTick';
import { BUS_COUNT, busNamePath, CH_COUNT, chDcaPath, chLevelPath, chNamePath, dcaFaderPath, dcaNamePath, dcaOnPath, inDca, outOnPath, outPath, Target, targetId } from '../xair/addresses';
import { Group, moveMembers, snapshot as sendSnap } from '../xair/groups';
import { dbToFader, faderToDb } from '../xair/levels';
import { changedCount, restore, Snapshot } from '../xair/snapshot';
import { useParam } from '../xair/useParam';
import { XAirClient } from '../xair/XAirClient';
import { load } from '../store/persist';
import { Theme } from '../ui/theme';
import { MonConfig } from '../xair/monitor';
import { InviteSheet } from './InviteSheet';
import { ChecklistSheet, ClipHistoryCard, JournalSheet, RescueButton, SpeakButton } from './ConcertExtras';
import { InputSheet } from './InputSheet';
import { HoldButton } from '../ui/HoldButton';
import { useLevels } from '../xair/useMeter';
import { meterIndex } from '../xair/addresses';
import { StagePlanSheet } from './StagePlanSheet';
import { Fader } from '../ui/Fader';
import { chOnPath } from '../xair/addresses';
import { save } from '../store/persist';
import { RecCard, RecorderSheet } from './RecorderSheet';


function useGroups(client: XAirClient): Group[] {
  const [tick, setTick] = useState(0);
  useEffect(() => client.on('*', (_v, p) => (p.endsWith('/grp/dca') || p.startsWith('/dca/')) && setTick((t) => t + 1)), [client]);
  const out: Group[] = [];
  for (let k = 1; k <= 4; k++) {
    const members = Array.from({ length: CH_COUNT }, (_, c) => c + 1).filter((ch) => inDca(Number(client.get(chDcaPath(ch)) ?? 0), k));
    if (members.length) out.push({ k, name: String(client.get(dcaNamePath(k)) ?? '') || `Groupe ${k}`, members });
  }
  void tick;
  return out;
}

export function StageScreen(props: { client: XAirClient; theme: Theme; locked: boolean; onToggleLock: () => void; onMonitor: (cfg: MonConfig) => void; night?: boolean; onNight?: () => void }) {
  const { client, theme } = props;
  const groups = useGroups(client);
  useAnyTick(client, 150);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [changed, setChanged] = useState(0);
  const [mix, setMix] = useState<Target>({ kind: 'main' });
  const [invite, setInvite] = useState(false);
  const [checkOpen, setCheckOpen] = useState(false);
  const [journalOpen, setJournalOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [recOpen, setRecOpen] = useState(false);
  const [levelsView, setLevelsViewRaw] = useState(true); // de gros faders (comme une table), ou des vignettes − / +
  useEffect(() => { load<boolean | null>('concertFaders', null).then((v) => { if (v != null) setLevelsViewRaw(v); }).catch(() => {}); }, []);
  const setLevelsView = (v: boolean) => { setLevelsViewRaw(v); save('concertFaders', v).catch(() => {}); };
  const [openG, setOpenG] = useState<number[]>([]);
  const [gainCh, setGainCh] = useState<number | null>(null);
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [cur, setCur] = useState<Current | null>(null);
  const [sessOpen, setSessOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const lrOn = Number(useParam<number>(client, '/lr/mix/on', 1)) === 1;

  const reload = () => { load<Snapshot | null>('balance', null).then(setSnap); current().then(setCur); };
  useEffect(reload, []);
  // Compte des réglages modifiés depuis la balance, recalculé chaque seconde.
  useEffect(() => {
    if (!snap) return;
    const t = setInterval(() => setChanged(changedCount(client, snap)), 1000);
    setChanged(changedCount(client, snap));
    return () => clearInterval(t);
  }, [client, snap]);

  // Un seul geste : enregistrer la soirée fixe aussi le point de retour.
  const saveNow = async () => {
    setBusy(true);
    try { const sess = await saveCurrentSession(client); setSnap(sess.snap); } finally { setBusy(false); }
  };
  const askRestore = () => {
    if (!snap) return;
    Alert.alert('Revenir à l’enregistrement ?', `${changed} réglage${changed > 1 ? 's' : ''} vont reprendre leur valeur de ${hhmm(snap.at)}.`, [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Revenir', onPress: () => { safetyBackup(client, 'avant de revenir à l’enregistrement').catch(() => {}); restore(client, snap); } },
    ]);
  };

  const mixes: Target[] = [{ kind: 'main' }, ...Array.from({ length: BUS_COUNT }, (_, n) => ({ kind: 'bus', n: n + 1 }) as Target)];
  const mixName = (t: Target) => (t.kind === 'main' ? 'Façade' : String(client.get(busNamePath((t as { n: number }).n)) ?? '') || `Retour ${(t as { n: number }).n}`);

  const nudge = (g: Group, db: number) => {
    if (mix.kind === 'main') {
      const cur = faderToDb(Number(client.get(dcaFaderPath(g.k)) ?? 0.75));
      client.set(dcaFaderPath(g.k), { t: 'f', v: dbToFader((isFinite(cur) ? cur : -30) + db) });
    } else {
      moveMembers(client, sendSnap(client, g.members, mix), mix, db);
      const key = targetId(mix) + g.k;
      setOffsets((o) => ({ ...o, [key]: (o[key] ?? 0) + db }));
    }
  };

  const wide = useWindowDimensions().width >= 900;
  const locked = props.locked;
  const [undoN, setUndoN] = useState(client.undoCount);
  const [undone, setUndone] = useState(false);
  useEffect(() => client.onUndoChange(setUndoN), [client]);
  // vumètres : les 16 voies (avant fader), les 6 retours et la façade
  const meterIdx = [...Array.from({ length: CH_COUNT }, (_, c) => meterIndex.ch(c + 1)), ...Array.from({ length: BUS_COUNT }, (_, n) => meterIndex.bus(n + 1)), meterIndex.lrL, meterIndex.lrR];
  const lv = useLevels(client, meterIdx, (k) => k);
  const chLive = (c: number) => lv[meterIndex.ch(c)] ?? 0;
  const outLive = mix.kind === 'main' ? Math.max(lv[meterIndex.lrL] ?? 0, lv[meterIndex.lrR] ?? 0) : lv[meterIndex.bus((mix as { n: number }).n)] ?? 0;
  const lockBar = locked ? (
    <HoldButton label="🔒 Verrouillé · reste appuyé pour ouvrir" holdingLabel="Encore un peu…" sub="seuls les + / − marchent : pas de fausse manip" color={theme.accent} bg={theme.deep} fg={theme.text} subFg={theme.muted} onHold={props.onToggleLock} style={{ minWidth: 300 }} />
  ) : (
    <Pressable onPress={props.onToggleLock} accessibilityRole="button" style={{ minHeight: 48, minWidth: 220, paddingHorizontal: 14, borderRadius: 14, borderWidth: 2, borderColor: theme.accent, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: theme.onAccent, fontWeight: '900', fontSize: 14 }}>🔒 Verrouiller pour jouer</Text>
      <Text style={{ color: theme.onAccent, fontSize: 10 }}>on garde les + / −, le reste est protégé</Text>
    </Pressable>
  );
  const nightBtn = props.onNight && (
    <Pressable onPress={props.onNight} accessibilityRole="button" accessibilityLabel="Nuit rouge" accessibilityState={{ selected: !!props.night }}
      style={{ minHeight: 48, paddingHorizontal: 12, borderRadius: 14, borderWidth: 2, borderColor: props.night ? '#D93A3A' : theme.line2, backgroundColor: props.night ? '#2A0808' : theme.panel, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: props.night ? '#E05252' : theme.text, fontWeight: '900', fontSize: 13 }}>🌙 {props.night ? 'Nuit rouge' : 'Nuit rouge'}</Text>
      <Text style={{ color: theme.muted, fontSize: 10 }}>{props.night ? 'touche pour revenir' : 'scène sombre'}</Text>
    </Pressable>
  );
  const grouped = new Set(groups.flatMap((g) => g.members));
  const solos = Array.from({ length: CH_COUNT }, (_, c) => c + 1).filter((c) => !grouped.has(c) && !!String(client.get(chNamePath(c)) ?? ''));
  const mixColor = (t: Target) => MIX_COLORS[mixes.findIndex((m) => targetId(m) === targetId(t))] ?? theme.text;
  const named = Array.from({ length: CH_COUNT }, (_, c) => c + 1).filter((c) => !!String(client.get(chNamePath(c)) ?? ''));
  const viewSwitch = (
    <View style={{ flexDirection: 'row', alignSelf: 'flex-start', borderRadius: 12, padding: 3, gap: 3, backgroundColor: theme.deep }}>
      {([[true, 'Faders'], [false, 'Vignettes']] as const).map(([v, l]) => (
        <Pressable key={l} onPress={() => setLevelsView(v)} accessibilityState={{ selected: levelsView === v }} style={{ minHeight: 40, paddingHorizontal: 14, borderRadius: 10, justifyContent: 'center', backgroundColor: levelsView === v ? theme.accent : 'transparent' }}>
          <Text style={{ color: levelsView === v ? theme.onAccent : theme.text, fontSize: 13, fontWeight: '800' }}>{l}</Text>
        </Pressable>
      ))}
    </View>
  );
  const levelCols = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 6, paddingBottom: 4, minHeight: 300, flexGrow: 1 }}>
      {named.map((c) => <LevelCol key={c} client={client} ch={c} mix={mix} theme={theme} live={chLive(c)} onNudge={(d) => nudgeCh(c, d)} />)}
      {!named.length && <Text style={{ color: theme.muted, fontSize: 13 }}>Nomme tes voies pour les voir ici.</Text>}
    </ScrollView>
  );
  const nudgeCh = (c: number, db: number) => {
    const p = chLevelPath(c, mix);
    const v = Number(client.get(p) ?? 0);
    const d = faderToDb(v);
    const n = (isFinite(d) && v > 0 ? d : -30) + db;
    client.set(p, f(n < -50 ? 0 : dbToFader(Math.min(10, n))));
  };

  // ---- tablette, vue « Faders » : une tranche par instrument, comme sur une table
  const [fadH, setFadH] = useState(0);
  const faderCols = (
    <View style={{ flex: 1 }} onLayout={(e) => setFadH(e.nativeEvent.layout.height)}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 8, flexGrow: 1 }}>
        <MasterCol client={client} mix={mix} name={mix.kind === 'main' ? 'Le public' : mixName(mix)} color={mixColor(mix)} theme={theme} live={outLive} h={fadH} locked={locked} />
        {groups.map((g) => (
          <React.Fragment key={'fg' + g.k}>
            <GroupCol client={client} g={g} mix={mix} theme={theme} live={Math.max(0, ...g.members.map(chLive))} h={fadH} locked={locked} onNudge={(d) => nudge(g, d)} open={openG.includes(g.k)} onToggle={() => setOpenG((o) => (o.includes(g.k) ? o.filter((x) => x !== g.k) : [...o, g.k]))} />
            {openG.includes(g.k) && g.members.map((c) => <ChCol key={'fgm' + c} client={client} ch={c} mix={mix} theme={theme} live={chLive(c)} h={fadH} locked={locked} onNudge={(d) => nudgeCh(c, d)} />)}
          </React.Fragment>
        ))}
        {solos.map((c) => <ChCol key={'f' + c} client={client} ch={c} mix={mix} theme={theme} live={chLive(c)} h={fadH} locked={locked} onNudge={(d) => nudgeCh(c, d)} />)}
      </ScrollView>
    </View>
  );

  // ---- tablette : tout sur un écran, sans défiler
  const [gridH, setGridH] = useState(0);
  const [gridW, setGridW] = useState(0);
  const tiles = 1 + groups.reduce((n, g) => n + 1 + (openG.includes(g.k) ? g.members.length : 0), 0) + solos.length;
  const cols = tiles <= 6 ? 3 : tiles <= 8 ? 4 : tiles <= 15 ? 5 : tiles <= 24 ? 6 : 7;
  const rows = Math.max(1, Math.ceil(tiles / cols));
  const tileH = gridH ? Math.max(92, Math.min(290, Math.floor((gridH - (rows - 1) * 8) / rows))) : 120;
  const fits = !gridH || rows * tileH + (rows - 1) * 8 <= gridH + 1;
  const tw = gridW ? Math.floor((gridW - (cols - 1) * 8) / cols) : `${(100 - cols * 2) / cols}%`;
  const toolBtn = (label: string, sub: string, onPress: () => void, colors?: { bg: string; bd: string; fg: string; sub: string }) => (
    <Pressable onPress={onPress} style={[styles.toolS, { backgroundColor: colors?.bg ?? theme.panel, borderColor: colors?.bd ?? theme.line }]}>
      <Text numberOfLines={1} style={{ color: colors?.fg ?? theme.text, fontSize: 13, fontWeight: '800' }}>{label}</Text>
      <Text numberOfLines={1} style={{ color: colors?.sub ?? theme.muted, fontSize: 10 }}>{sub}</Text>
    </Pressable>
  );
  const tileList = (
    <>
      <MasterTile client={client} mix={mix} name={mix.kind === 'main' ? 'Le public' : mixName(mix)} color={mixColor(mix)} theme={theme} w={tw} h={fits ? tileH : undefined} live={outLive} />
      {groups.map((g) => (
        <React.Fragment key={'g' + g.k}>
          <GroupTile client={client} g={g} mix={mix} theme={theme} wide={wide} locked={locked} live={Math.max(0, ...g.members.map(chLive))} w={tw} h={fits ? tileH : undefined} onNudge={(d) => nudge(g, d)} open={openG.includes(g.k)} onToggle={() => setOpenG((o) => (o.includes(g.k) ? o.filter((x) => x !== g.k) : [...o, g.k]))} />
          {openG.includes(g.k) && g.members.map((c) => <ChTile key={'gm' + c} live={chLive(c)} client={client} ch={c} mix={mix} theme={theme} wide={wide} w={tw} h={fits ? tileH : undefined} onNudge={(d) => nudgeCh(c, d)} />)}
        </React.Fragment>
      ))}
      {solos.map((c) => <ChTile key={c} live={chLive(c)} client={client} ch={c} mix={mix} theme={theme} wide={wide} w={tw} h={fits ? tileH : undefined} onNudge={(d) => nudgeCh(c, d)} />)}
    </>
  );
  if (wide) return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      {/* en haut, une seule ligne : pour qui je règle, comment je regarde, nuit, verrou */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 8 }}>
        <Text style={{ color: theme.text, fontSize: 22, fontWeight: '900' }}>Concert</Text>
        <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '800', marginLeft: 6 }}>Je règle pour</Text>
        {/* les mêmes pastilles que sur l'écran Table */}
        <View style={{ flex: 1, minWidth: 0 }}><MixChips client={client} target={mix} theme={theme} onPick={setMix} /></View>
        {viewSwitch}{nightBtn}{lockBar}
      </View>
      {/* au milieu : plus fort / moins fort, sur toute la largeur */}
      <View style={[styles.card, { flex: 1, marginHorizontal: 14, backgroundColor: theme.panel, borderColor: mixColor(mix), paddingBottom: 10 }]}>
        {groups.length === 0 && solos.length === 0 && <Text style={{ color: theme.muted, fontSize: 13 }}>Nomme tes voies ou crée des groupes (Table › Groupes) pour les voir ici.</Text>}
        <View style={{ flex: 1 }} onLayout={(e) => { setGridH(e.nativeEvent.layout.height); setGridW(e.nativeEvent.layout.width); }}>
          {levelsView ? faderCols : fits ? <View style={[styles.grid, { gap: 8 }]}>{tileList}</View> : <ScrollView contentContainerStyle={[styles.grid, { gap: 8 }]}>{tileList}</ScrollView>}
        </View>
      </View>
      {/* en bas, toujours au même endroit : les trois gestes d'urgence, puis ma soirée et les outils */}
      <View style={{ flexDirection: 'row', alignItems: 'stretch', gap: 8, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 12 }}>
        <View style={{ flex: 1.2 }}><RescueButton client={client} theme={theme} /></View>
        <View style={{ flex: 1 }}><SpeakButton client={client} theme={theme} locked={locked} /></View>
        <View style={{ flex: 1.2 }}>
            {locked && lrOn ? (
              <HoldButton label="⏸ Pause · couper le public" sub="verrouillé : reste appuyé" color="#EF4444" bg="transparent" fg="#FCA5A5" subFg={theme.muted} onHold={() => client.set('/lr/mix/on', i(0))} style={{ minHeight: 46 }} />
            ) : (
            <Pressable onPress={() => client.set('/lr/mix/on', i(lrOn ? 0 : 1))} style={[styles.pause, { minHeight: 46, borderColor: '#EF4444', backgroundColor: lrOn ? 'transparent' : '#EF4444' }]}>
              <Text style={{ color: lrOn ? '#FCA5A5' : '#1A0505', fontWeight: '800', fontSize: 14 }}>{lrOn ? '⏸ Pause entre deux morceaux' : '▶ Remettre le son du public'}</Text>
              <Text style={{ color: lrOn ? theme.muted : '#1A0505', fontSize: 10 }}>le public n’entend plus rien · les retours continuent</Text>
            </Pressable>
            )}
        </View>
        {/* défaire le dernier geste : un fader touché par erreur pendant un morceau */}
        <Pressable onPress={() => { if (client.undo()) { setUndone(true); setTimeout(() => setUndone(false), 2000); } }} disabled={!undoN} accessibilityLabel="Annuler le dernier geste" style={[styles.pause, { minHeight: 46, paddingHorizontal: 14, borderColor: theme.line2, backgroundColor: 'transparent', opacity: undoN || undone ? 1 : 0.4 }]}>
          <Text numberOfLines={1} style={{ color: theme.text, fontWeight: '800', fontSize: 14 }}>↶ Annuler</Text>
          <Text numberOfLines={1} style={{ color: undone ? theme.ok : theme.muted, fontSize: 10 }}>{undone ? '✓ remis comme avant' : 'le dernier geste'}</Text>
        </Pressable>
        <Pressable onPress={saveNow} accessibilityLabel="Garder ces réglages" style={[styles.pause, { minHeight: 46, paddingHorizontal: 14, borderColor: !snap || changed ? theme.accent : theme.line2, backgroundColor: !snap || changed ? theme.accent : 'transparent' }]}>
          <Text numberOfLines={1} style={{ color: !snap || changed ? theme.onAccent : theme.text, fontWeight: '800', fontSize: 14 }}>{busy ? '…' : !snap ? '💾 Garder ces réglages' : changed ? `💾 Garder · ${changed} changé${changed > 1 ? 's' : ''}` : '✓ Réglages gardés'}</Text>
          <Text numberOfLines={1} style={{ color: !snap || changed ? theme.onAccent : theme.muted, fontSize: 10 }}>{snap ? `la dernière fois à ${hhmm(snap.at)}` : 'quand le son est bon'}</Text>
        </Pressable>
        <Pressable onPress={() => setToolsOpen(true)} accessibilityLabel="Outils : inviter, check-list, plan de scène, journal" style={[styles.pause, { minHeight: 46, paddingHorizontal: 16, borderColor: theme.line2, backgroundColor: 'transparent' }]}>
          <Text style={{ color: theme.text, fontWeight: '900', fontSize: 16 }}>•••</Text>
          <Text style={{ color: theme.muted, fontSize: 10 }}>Outils</Text>
        </Pressable>
      </View>
      {toolsOpen && (
        <Pressable onPress={() => setToolsOpen(false)} style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'flex-end', justifyContent: 'flex-end', padding: 14, paddingBottom: 84 }}>
          <Pressable onPress={() => {}} style={[styles.card, { width: 380, gap: 8, backgroundColor: theme.panel, borderColor: theme.line2 }]}>
            <Pressable onPress={() => { setToolsOpen(false); setSessOpen(true); }} accessibilityLabel="Renommer, changer de soirée, sauvegardes" style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={[styles.kicker, { color: theme.muted }]}>MON MIXAGE</Text>
              <Text numberOfLines={1} style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>{cur?.name ?? '…'} <Text style={{ color: theme.muted, fontSize: 12 }}>✎ renommer, changer</Text></Text>
            </Pressable>
            <Btn theme={theme} small icon="↺" label="Revenir aux réglages gardés" a11y="Revenir à l’enregistrement" disabled={!snap || !changed || locked} onPress={() => { setToolsOpen(false); askRestore(); }} />
            <ClipHistoryCard client={client} theme={theme} onOpen={(c) => { setToolsOpen(false); setGainCh(c); }} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {toolBtn('📱 Inviter', 'il règle son retour', () => { setToolsOpen(false); setInvite(true); }, { bg: '#13261E', bd: '#1F6F4A', fg: '#A7F3D0', sub: '#6EE7B7' })}
              {toolBtn('✅ Check-list', 'tout est prêt ?', () => { setToolsOpen(false); setCheckOpen(true); })}
              {toolBtn('🗺 Plan de scène', 'qui est branché où', () => { setToolsOpen(false); setPlanOpen(true); })}
              {toolBtn('📓 Journal', 'qui a changé quoi', () => { setToolsOpen(false); setJournalOpen(true); })}
            </View>
          </Pressable>
        </Pressable>
      )}
      <SessionsScreen client={client} theme={theme} visible={sessOpen} onClose={() => { setSessOpen(false); reload(); }} />
      <ChecklistSheet client={client} theme={theme} visible={checkOpen} onClose={() => setCheckOpen(false)} />
      <JournalSheet theme={theme} visible={journalOpen} onClose={() => setJournalOpen(false)} />
      <RecorderSheet client={client} theme={theme} visible={recOpen} onClose={() => setRecOpen(false)} />
      <InputSheet client={client} ch={gainCh} theme={theme} onClose={() => setGainCh(null)} />
      <StagePlanSheet client={client} theme={theme} visible={planOpen} onClose={() => setPlanOpen(false)} />
      <InviteSheet client={client} theme={theme} visible={invite} onClose={() => setInvite(false)} onTryHere={(cfg) => { setInvite(false); props.onMonitor(cfg); }} />
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      <ScreenHeader theme={theme} title="Concert" sub="Ta soirée et la télécommande : gros boutons, l’essentiel seulement">
        <View style={{ flexDirection: 'row', gap: 8 }}>{nightBtn}{lockBar}</View>
      </ScreenHeader>

      <ScrollView contentContainerStyle={styles.body}>
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: 12 }}>
          {/* 1. MA SOIRÉE : enregistrer, revenir, changer */}
          <Card theme={theme} style={{ flex: 1 }}>
            <Step n={1} title="Ma soirée" theme={theme} />
            <Pressable onPress={() => setSessOpen(true)} accessibilityLabel="Renommer, changer de soirée, sauvegardes">
              <Text numberOfLines={1} style={{ color: theme.text, fontSize: 16, fontWeight: '800' }}>{cur?.name ?? '…'} <Text style={{ color: theme.muted, fontSize: 13 }}>✎</Text></Text>
            </Pressable>
            <Text style={{ color: !snap ? theme.muted : changed ? SEM.warnSoft : theme.ok, fontSize: 12, fontWeight: '700' }}>
              {!snap ? 'Pas encore gardée. Quand le son est bon, garde ces réglages : tu pourras y revenir d’un geste.' : changed ? `Gardée à ${hhmm(snap.at)} · ${changed} réglage${changed > 1 ? 's' : ''} bougé${changed > 1 ? 's' : ''} depuis` : `✓ Gardée à ${hhmm(snap.at)} · rien n’a bougé`}
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Btn theme={theme} kind={!snap || changed ? 'primary' : 'outline'} icon="💾" label={busy ? '…' : 'Garder'} onPress={saveNow} style={{ flex: 1 }} />
              <Btn theme={theme} icon="↺" label="Revenir" a11y="Revenir à l’enregistrement" disabled={!snap || !changed || locked} onPress={askRestore} style={{ flex: 1 }} />
            </View>
            <Btn theme={theme} kind="ghost" small label="Nouvelle soirée · anciennes soirées · sauvegardes ›" onPress={() => setSessOpen(true)} />
          </Card>
          {/* 3. URGENCES */}
          <View style={[styles.card, { flex: 1, backgroundColor: theme.panel, borderColor: '#7F1D1D' }]}>
            <Step n="!" title="En cas de problème" theme={theme} color="#EF4444" />
            <RescueButton client={client} theme={theme} />
            <SpeakButton client={client} theme={theme} locked={locked} />
            {locked && lrOn ? <HoldButton label="⏸ Pause : couper le son du public (façade)" sub="verrouillé : reste appuyé" color="#EF4444" bg="transparent" fg="#FCA5A5" subFg={theme.muted} onHold={() => client.set('/lr/mix/on', i(0))} style={{ minHeight: 60 }} /> : (
            <Pressable onPress={() => client.set('/lr/mix/on', i(lrOn ? 0 : 1))} style={[styles.pause, { borderColor: '#EF4444', backgroundColor: lrOn ? 'transparent' : '#EF4444' }]}>
              <Text style={{ color: lrOn ? '#FCA5A5' : '#1A0505', fontWeight: '800', fontSize: 15 }}>{lrOn ? '⏸ Pause : couper le son du public (façade)' : '▶ Remettre le son'}</Text>
              <Text style={{ color: lrOn ? theme.muted : '#1A0505', fontSize: 11 }}>le public n’entend plus rien · les retours continuent</Text>
            </Pressable>
            )}
          </View>
        </View>

        <ClipHistoryCard client={client} theme={theme} onOpen={setGainCh} />


        {/* 2. PENDANT */}
        <View style={[styles.card, { backgroundColor: theme.panel, borderColor: mixColor(mix) }]}>
          <Step n={2} title="Pendant : plus fort / moins fort" theme={theme} />
          <Text style={{ color: theme.muted, fontSize: 12 }}>D’abord : pour qui ?</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {mixes.map((t, k) => {
              const on = targetId(t) === targetId(mix);
              const c = MIX_COLORS[k] ?? theme.text;
              return (
                <Pressable key={targetId(t)} onPress={() => setMix(t)} accessibilityState={{ selected: on }} style={[styles.mix, on ? { backgroundColor: c, borderColor: c } : { backgroundColor: theme.deep, borderColor: c }]}>
                  <Text style={{ color: on ? '#0B0D10' : theme.text, fontWeight: '800', fontSize: 14 }}>{t.kind === 'main' ? '👥 Le public' : `🎧 ${mixName(t)}`}</Text>
                  <Text style={{ color: on ? '#0B0D10' : theme.muted, fontSize: 10 }}>{getLevel().words === 'simple' ? (t.kind === 'main' ? 'le public' : `retour ${(t as { n: number }).n}`) : t.kind === 'main' ? 'public · MAIN' : `retour · AUX ${(t as { n: number }).n}`}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <Text style={{ color: theme.text, fontSize: 14, fontWeight: '800' }}>Puis : quoi ? <Text style={{ color: theme.muted, fontWeight: '600', fontSize: 12 }}>(chaque appui = 2 dB)</Text></Text>
          {groups.length === 0 && solos.length === 0 && <Text style={{ color: theme.muted, fontSize: 13 }}>Nomme tes voies ou crée des groupes (Table › Groupes) pour les voir ici.</Text>}
          {viewSwitch}
          {levelsView && <View style={{ height: 340 }}>{levelCols}</View>}
          <View style={[styles.grid, levelsView ? { display: 'none' } : null]}>
            <MasterTile client={client} mix={mix} name={mix.kind === 'main' ? 'Le public' : mixName(mix)} color={mixColor(mix)} theme={theme} w={wide ? '24%' : '48.6%'} live={outLive} />
            {groups.map((g) => (
              <React.Fragment key={'g' + g.k}>
                <GroupTile client={client} g={g} mix={mix} theme={theme} wide={wide} locked={locked} live={Math.max(0, ...g.members.map(chLive))} onNudge={(d) => nudge(g, d)} open={openG.includes(g.k)} onToggle={() => setOpenG((o) => (o.includes(g.k) ? o.filter((x) => x !== g.k) : [...o, g.k]))} />
                {/* groupe déplié : chaque voie du groupe se règle à part */}
                {openG.includes(g.k) && g.members.map((c) => <ChTile key={'gm' + c} live={chLive(c)} client={client} ch={c} mix={mix} theme={theme} wide={wide} onNudge={(d) => nudgeCh(c, d)} />)}
              </React.Fragment>
            ))}
            {solos.map((c) => <ChTile key={c} live={chLive(c)} client={client} ch={c} mix={mix} theme={theme} wide={wide} onNudge={(d) => nudgeCh(c, d)} />)}
          </View>
        </View>

        {/* 4. OUTILS */}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Pressable onPress={() => setInvite(true)} style={[styles.card, styles.tool, { backgroundColor: '#13261E', borderColor: '#1F6F4A' }]}>
            <Text style={{ color: '#A7F3D0', fontSize: 15, fontWeight: '800' }}>📱 Inviter un musicien</Text>
            <Text style={{ color: '#6EE7B7', fontSize: 11 }}>QR code : il règle son retour lui-même</Text>
          </Pressable>
          <Pressable onPress={() => setCheckOpen(true)} style={[styles.card, styles.tool, { backgroundColor: theme.panel, borderColor: theme.line }]}>
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>✅ Check-list</Text>
            <Text style={{ color: theme.muted, fontSize: 11 }}>tout est prêt avant de jouer ?</Text>
          </Pressable>
          <Pressable onPress={() => setPlanOpen(true)} style={[styles.card, styles.tool, { backgroundColor: theme.panel, borderColor: theme.line }]}>
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>🗺 Plan de scène</Text>
            <Text style={{ color: theme.muted, fontSize: 11 }}>qui est branché où · à partager</Text>
          </Pressable>
          <Pressable onPress={() => setJournalOpen(true)} style={[styles.card, styles.tool, { backgroundColor: theme.panel, borderColor: theme.line }]}>
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>📓 Journal</Text>
            <Text style={{ color: theme.muted, fontSize: 11 }}>qui a changé quoi, et quand</Text>
          </Pressable>
        </View>
      </ScrollView>
      <SessionsScreen client={client} theme={theme} visible={sessOpen} onClose={() => { setSessOpen(false); reload(); }} />
      <ChecklistSheet client={client} theme={theme} visible={checkOpen} onClose={() => setCheckOpen(false)} />
      <JournalSheet theme={theme} visible={journalOpen} onClose={() => setJournalOpen(false)} />
      <RecorderSheet client={client} theme={theme} visible={recOpen} onClose={() => setRecOpen(false)} />
      <InputSheet client={client} ch={gainCh} theme={theme} onClose={() => setGainCh(null)} />
      <StagePlanSheet client={client} theme={theme} visible={planOpen} onClose={() => setPlanOpen(false)} />
      <InviteSheet client={client} theme={theme} visible={invite} onClose={() => setInvite(false)} onTryHere={(cfg) => { setInvite(false); props.onMonitor(cfg); }} />
    </View>
  );
}

function Step({ n, title, theme, color }: { n: number | string; title: string; theme: Theme; color?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: color ?? theme.accent, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#0B0B0F', fontWeight: '900' }}>{n}</Text></View>
      <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>{title}</Text>
    </View>
  );
}

function Level({ v, color, theme }: { v: number; color: string; theme: Theme }) {
  const d = faderToDb(v);
  const pct = !isFinite(d) || v <= 0 ? 0 : Math.max(3, Math.min(100, ((d + 50) / 60) * 100));
  return (
    <View style={{ height: 12, borderRadius: 6, backgroundColor: theme.meterBg, overflow: 'hidden' }}>
      <View style={{ width: `${pct}%`, height: 12, backgroundColor: color }} />
    </View>
  );
}

/** Vumètre en direct : qui joue en ce moment (vert, jaune, rouge en haut). */
function LiveBar({ v, theme }: { v: number; theme: Theme }) {
  const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
  const c = v > 0.93 ? '#EF4444' : v > 0.8 ? '#FACC15' : '#22C55E';
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.meterBg, overflow: 'hidden' }}>
      <View style={{ width: `${pct}%`, height: 6, backgroundColor: c }} />
    </View>
  );
}
const playing = (v?: number) => (v ?? 0) > 0.45;

/** Vue « niveaux » : une colonne par voie, le son qui arrive en barre, le réglage en trait, + et − aux deux bouts. */
/** Une tranche façon table de mixage : nom, niveau en dB, un vrai fader avec son vumètre, puis − / + et « Couper ». */
function FaderCol(p: { name: string; tag?: string; color: string; theme: Theme; v: number; live: number; h: number; locked: boolean; on?: boolean; hint?: string;
  onChange?: (v: number) => void; onNudge: (db: number) => void; onMute?: () => void; foot?: React.ReactNode }) {
  const { theme } = p;
  const d = faderToDb(p.v);
  const off = p.on === false;
  const fh = Math.max(130, p.h - 196 - (p.foot ? 30 : 0));
  const lv = Math.max(0, Math.min(1, p.live));
  const pm = (label: string, db: number) => (
    <Pressable onPress={() => p.onNudge(db)} accessibilityLabel={`${db > 0 ? 'Monter' : 'Baisser'} ${p.name}`} style={{ flex: 1, minHeight: 50, borderRadius: 12, borderWidth: 1, borderColor: theme.line2, backgroundColor: theme.panel, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: theme.text, fontSize: 26, fontWeight: '800', lineHeight: 30 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flex: 1, minWidth: 104, maxWidth: 190, borderRadius: 16, borderWidth: playing(p.live) || p.tag ? 2 : 1, borderColor: off ? '#7F1D1D' : p.color, backgroundColor: off ? '#2A1414' : theme.deep, padding: 8, gap: 6, alignItems: 'center' }}>
      <View style={{ alignSelf: 'stretch', minHeight: 34, justifyContent: 'center' }}>
        {!!p.tag && <Text style={{ color: p.color, fontSize: 9, fontWeight: '900', textAlign: 'center', letterSpacing: 0.6 }}>{p.tag}</Text>}
        <Text numberOfLines={p.tag ? 1 : 2} style={{ color: theme.text, fontSize: 14, fontWeight: '800', textAlign: 'center' }}>{p.name}</Text>
      </View>
      <Text style={{ color: off ? '#FCA5A5' : p.color, fontSize: 18, fontWeight: '900' }}>{off ? 'COUPÉ' : !isFinite(d) || p.v <= 0 ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(0)} dB`}</Text>
      <View style={{ height: fh, justifyContent: 'center' }} pointerEvents={p.locked || !p.onChange ? 'none' : 'auto'}>
        {p.onChange
          ? <Fader value={p.v} onChange={p.onChange} color={p.color} theme={theme} height={fh} label={p.name} meter={lv} clip={lv > 0.97} narrow />
          : (
            <View style={{ flex: 1, width: 30, borderRadius: 8, backgroundColor: theme.line, overflow: 'hidden', justifyContent: 'flex-end' }}>
              <View style={{ height: `${Math.round(lv * 100)}%`, backgroundColor: lv > 0.92 ? '#EF4444' : lv > 0.75 ? '#FACC15' : '#22C55E' }} />
              <View style={{ position: 'absolute', left: 0, right: 0, bottom: `${Math.round(Math.max(0, Math.min(1, p.v)) * 100)}%`, height: 4, backgroundColor: p.color }} />
            </View>
          )}
      </View>
      <View style={{ alignSelf: 'stretch', flexDirection: 'row', gap: 6 }}>{pm('−', -2)}{pm('+', 2)}</View>
      {p.onMute ? (
        <Pressable onPress={p.onMute} disabled={p.locked && !off} accessibilityLabel={off ? `Remettre ${p.name}` : `Couper ${p.name}`} style={{ alignSelf: 'stretch', minHeight: 40, borderRadius: 10, borderWidth: 1, borderColor: off ? '#EF4444' : theme.line2, backgroundColor: off ? '#EF4444' : 'transparent', alignItems: 'center', justifyContent: 'center', opacity: p.locked && !off ? 0.4 : 1 }}>
          <Text style={{ color: off ? '#1A0505' : theme.muted, fontSize: 12, fontWeight: '800' }}>{off ? 'Remettre' : 'Couper'}</Text>
        </Pressable>
      ) : <Text numberOfLines={2} style={{ minHeight: 40, color: theme.muted, fontSize: 10, textAlign: 'center' }}>{p.hint ?? ''}</Text>}
      {p.foot}
    </View>
  );
}
function MasterCol(props: { client: XAirClient; mix: Target; name: string; color: string; theme: Theme; live: number; h: number; locked: boolean }) {
  const { client, mix } = props;
  const path = outPath(mix);
  const v = Number(useParam<number>(client, path, 0.75));
  const on = Number(useParam<number>(client, outOnPath(mix), 1)) === 1;
  const bump = (db: number) => { const cur = faderToDb(v); client.set(path, f(dbToFader(Math.min(10, (isFinite(cur) ? cur : -40) + db)))); };
  return <FaderCol name={props.name} tag="TOUT" color={props.color} theme={props.theme} v={v} on={on} live={props.live} h={props.h} locked={props.locked} onChange={(x) => client.set(path, f(x))} onNudge={bump} hint={mix.kind === 'main' ? 'le volume général de la salle' : 'tout son retour d’un coup'} />;
}
function GroupCol(props: { client: XAirClient; g: Group; mix: Target; theme: Theme; live: number; h: number; locked: boolean; onNudge: (db: number) => void; open: boolean; onToggle: () => void }) {
  const { client, g, mix, theme } = props;
  const fader = Number(useParam<number>(client, dcaFaderPath(g.k), 0.75));
  const on = Number(useParam<number>(client, dcaOnPath(g.k), 1)) === 1;
  const isMain = mix.kind === 'main';
  const sends = g.members.map((c) => Number(client.get(chLevelPath(c, mix)) ?? 0)).filter((x) => x > 0);
  const v = isMain ? fader : sends.length ? sends.reduce((a, b) => a + b, 0) / sends.length : 0;
  const name = String(useParam<string>(client, dcaNamePath(g.k), '')) || `Groupe ${g.k}`;
  return (
    <FaderCol name={name} tag="GROUPE" color={GROUP_COLORS[g.k - 1] ?? '#F59E0B'} theme={theme} v={v} on={isMain ? on : undefined} live={props.live} h={props.h} locked={props.locked}
      onChange={isMain ? (x) => client.set(dcaFaderPath(g.k), f(x)) : undefined} onNudge={props.onNudge} onMute={isMain ? () => client.set(dcaOnPath(g.k), i(on ? 0 : 1)) : undefined}
      foot={<Pressable onPress={props.onToggle} accessibilityState={{ expanded: props.open }} style={{ minHeight: 30, justifyContent: 'center' }}><Text style={{ color: GROUP_COLORS[g.k - 1] ?? '#F59E0B', fontSize: 11, fontWeight: '800' }}>{props.open ? '◂ Replier' : `Déplier ▸ ${g.members.length}`}</Text></Pressable>} />
  );
}
function ChCol({ client, ch, mix, theme, live, h, locked, onNudge }: { client: XAirClient; ch: number; mix: Target; theme: Theme; live: number; h: number; locked: boolean; onNudge: (db: number) => void }) {
  const path = chLevelPath(ch, mix);
  const v = Number(useParam<number>(client, path, 0));
  const name = String(useParam<string>(client, chNamePath(ch), '')) || `Voie ${ch}`;
  const col = chColorOf(Number(useParam<number>(client, `/ch/${String(ch).padStart(2, '0')}/config/color`, 0)), ch);
  const on = Number(useParam<number>(client, chOnPath(ch), 1)) === 1;
  const isMain = mix.kind === 'main';
  return <FaderCol name={name} color={col} theme={theme} v={v} on={isMain ? on : undefined} live={live} h={h} locked={locked} onChange={(x) => client.set(path, f(x))} onNudge={onNudge} onMute={isMain ? () => client.set(chOnPath(ch), i(on ? 0 : 1)) : undefined} />;
}
function LevelCol({ client, ch, mix, theme, live, onNudge }: { client: XAirClient; ch: number; mix: Target; theme: Theme; live: number; onNudge: (db: number) => void }) {
  const v = Number(useParam<number>(client, chLevelPath(ch, mix), 0));
  const name = String(useParam<string>(client, chNamePath(ch), '')) || `Voie ${ch}`;
  const col = chColorOf(Number(useParam<number>(client, `/ch/${String(ch).padStart(2, '0')}/config/color`, 0)), ch);
  const d = faderToDb(v);
  const lv = Math.max(0, Math.min(1, live));
  return (
    <View style={{ width: 72, borderWidth: 1, borderColor: playing(live) ? col : theme.line, borderRadius: 12, backgroundColor: theme.deep, padding: 5, gap: 5, alignItems: 'center' }}>
      <Pressable onPress={() => onNudge(2)} accessibilityLabel={`Monter ${name}`} style={{ alignSelf: 'stretch', minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: theme.line2, backgroundColor: theme.panel, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: theme.text, fontSize: 24, fontWeight: '800' }}>+</Text></Pressable>
      <Text style={{ color: theme.text, fontSize: 12, fontWeight: '800' }}>{!isFinite(d) || v <= 0 ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(0)}`}</Text>
      <View style={{ flex: 1, minHeight: 90, width: 26, borderRadius: 6, backgroundColor: theme.line, overflow: 'hidden', justifyContent: 'flex-end' }}>
        <View style={{ height: `${Math.round(lv * 100)}%`, backgroundColor: lv > 0.92 ? '#EF4444' : lv > 0.75 ? '#FACC15' : '#22C55E' }} />
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`, height: 3, backgroundColor: col }} />
      </View>
      <Pressable onPress={() => onNudge(-2)} accessibilityLabel={`Baisser ${name}`} style={{ alignSelf: 'stretch', minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: theme.line2, backgroundColor: theme.panel, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: theme.text, fontSize: 24, fontWeight: '800' }}>−</Text></Pressable>
      <Text numberOfLines={2} style={{ color: theme.text, fontSize: 11, fontWeight: '700', textAlign: 'center', minHeight: 28 }}>{name}</Text>
    </View>
  );
}

function ChTile(props: { live?: number; client: XAirClient; ch: number; mix: Target; theme: Theme; wide: boolean; onNudge: (db: number) => void; w?: string | number; h?: number }) {
  const { client, ch, mix, theme } = props;
  const v = Number(useParam<number>(client, chLevelPath(ch, mix), 0));
  const name = String(useParam<string>(client, chNamePath(ch), '')) || `Voie ${ch}`;
  const col = chColorOf(Number(useParam<number>(client, `/ch/${String(ch).padStart(2, '0')}/config/color`, 0)), ch);
  const d = faderToDb(v);
  return (
    <View style={[styles.tile, { width: (props.w ?? (props.wide ? '24%' : '48.6%')) as number, backgroundColor: theme.deep, borderColor: col, borderWidth: playing(props.live) ? 3 : 1 }, props.h ? { height: props.h, padding: 8, gap: 4 } : null]}>
      <View style={styles.tileHead}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: playing(props.live) ? '#22C55E' : theme.line2 }} />
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16, flex: 1 }} numberOfLines={1}>{name}</Text>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 14 }}>{!isFinite(d) || v <= 0 ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(0)} dB`}</Text>
      </View>
      <Level v={v} color={col} theme={theme} />
      <LiveBar v={props.live ?? 0} theme={theme} />
      <View style={{ flexDirection: 'row', gap: 6, flex: props.h ? 1 : undefined }}>
        <Pressable onPress={() => props.onNudge(-2)} accessibilityLabel={`Baisser ${name}`} style={[styles.big, { borderColor: theme.line2, backgroundColor: theme.panel }]}><Text style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>−</Text></Pressable>
        <Pressable onPress={() => props.onNudge(2)} accessibilityLabel={`Monter ${name}`} style={[styles.big, { borderColor: theme.line2, backgroundColor: theme.panel }]}><Text style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>+</Text></Pressable>
      </View>
    </View>
  );
}

/** « Tout » : le volume général de la cible choisie (la façade ou un retour), d'un coup. */
function MasterTile(props: { live?: number; client: XAirClient; mix: Target; name: string; color: string; theme: Theme; w?: string | number; h?: number }) {
  const { client, mix, theme } = props;
  const path = outPath(mix);
  const v = Number(useParam<number>(client, path, 0.75));
  const on = Number(useParam<number>(client, outOnPath(mix), 1)) === 1;
  const d = faderToDb(v);
  const bump = (db: number) => { const cur = faderToDb(v); client.set(path, f(dbToFader(Math.min(10, (isFinite(cur) ? cur : -40) + db)))); };
  return (
    <View style={[styles.tile, { width: (props.w ?? '48.6%') as number, backgroundColor: on ? theme.deep : '#2A1414', borderColor: on ? props.color : '#7F1D1D', borderWidth: 3 }, props.h ? { height: props.h, padding: 8, gap: 4 } : null]}>
      <View style={styles.tileHead}>
        <Text style={{ color: props.color, fontWeight: '900', fontSize: 10 }}>TOUT</Text>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16, flex: 1 }} numberOfLines={1}>{props.name}</Text>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 14 }}>{!on ? 'COUPÉ' : !isFinite(d) || v <= 0 ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(0)} dB`}</Text>
      </View>
      <Level v={v} color={props.color} theme={theme} />
      <LiveBar v={props.live ?? 0} theme={theme} />
      <View style={{ flexDirection: 'row', gap: 6, flex: props.h ? 1 : undefined }}>
        <Pressable onPress={() => bump(-2)} accessibilityLabel={`Baisser tout ${props.name}`} style={[styles.big, { borderColor: props.color, backgroundColor: theme.panel }]}><Text style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>−</Text></Pressable>
        <Pressable onPress={() => bump(2)} accessibilityLabel={`Monter tout ${props.name}`} style={[styles.big, { borderColor: props.color, backgroundColor: theme.panel }]}><Text style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>+</Text></Pressable>
      </View>
      <Text style={{ color: theme.muted, fontSize: 11 }}>{mix.kind === 'main' ? 'le volume général de la salle' : 'tout son retour d’un coup'}</Text>
    </View>
  );
}

function GroupTile(props: { live?: number; locked?: boolean; client: XAirClient; g: Group; mix: Target; theme: Theme; wide: boolean; onNudge: (db: number) => void; open?: boolean; onToggle?: () => void; w?: string | number; h?: number }) {
  const { client, g, mix, theme } = props;
  const fader = Number(useParam<number>(client, dcaFaderPath(g.k), 0.75));
  const on = Number(useParam<number>(client, dcaOnPath(g.k), 1)) === 1;
  const isMain = mix.kind === 'main';
  // pour un retour : niveau moyen des membres dans ce retour
  const sends = g.members.map((c) => Number(client.get(chLevelPath(c, mix)) ?? 0)).filter((x) => x > 0);
  const avg = sends.length ? sends.reduce((a, b) => a + b, 0) / sends.length : 0;
  const v = isMain ? fader : avg;
  const d = faderToDb(v);
  const gc = GROUP_COLORS[g.k - 1] ?? '#F59E0B';
  const text = !on && isMain ? 'COUPÉ' : !isFinite(d) || v <= 0 ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(0)} dB`;
  return (
    <View style={[styles.tile, { width: (props.w ?? (props.wide ? '24%' : '48.6%')) as number, backgroundColor: !on && isMain ? '#2A1414' : theme.deep, borderColor: !on && isMain ? '#7F1D1D' : gc, borderWidth: 2 }, props.h ? { height: props.h, padding: 8, gap: 4 } : null]}>
      <View style={styles.tileHead}>
        <Text style={{ color: gc, fontWeight: '900', fontSize: 10 }}>GROUPE</Text>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 16, flex: 1 }} numberOfLines={1}>{g.name}</Text>
        <Text style={{ color: theme.text, fontWeight: '800', fontSize: 14 }}>{text}</Text>
      </View>
      <Level v={v} color={gc} theme={theme} />
      <LiveBar v={props.live ?? 0} theme={theme} />
      <View style={{ flexDirection: 'row', gap: 6, flex: props.h ? 1 : undefined }}>
        <Pressable onPress={() => props.onNudge(-2)} accessibilityLabel={`Baisser ${g.name}`} style={[styles.big, { borderColor: theme.line2, backgroundColor: theme.panel }]}><Text style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>−</Text></Pressable>
        <Pressable onPress={() => props.onNudge(2)} accessibilityLabel={`Monter ${g.name}`} style={[styles.big, { borderColor: theme.line2, backgroundColor: theme.panel }]}><Text style={{ color: theme.text, fontSize: 26, fontWeight: '800' }}>+</Text></Pressable>
        {isMain && !props.locked && (
          <Pressable onPress={() => client.set(dcaOnPath(g.k), i(on ? 0 : 1))} style={[styles.big, { flex: 0.8, borderColor: on ? theme.line2 : theme.mute, backgroundColor: on ? theme.panel : theme.mute }]}>
            <Text style={{ color: on ? theme.text : theme.onMute, fontSize: 12, fontWeight: '800' }}>{on ? 'Couper' : 'Coupé'}</Text>
          </Pressable>
        )}
      </View>
      <Pressable onPress={props.onToggle} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: !!props.open }} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: props.h ? 22 : 30 }}>
        <Text style={{ color: gc, fontSize: 13, fontWeight: '900' }}>{props.open ? '◂ Replier' : 'Déplier ▸'}</Text>
        <Text style={{ color: theme.muted, fontSize: 11 }}>{g.members.length} voies{props.open ? ' · chacune se règle à part' : isMain ? '' : ' · toutes bougent ensemble'}</Text>
      </Pressable>
    </View>
  );
}

const hhmm = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')} h ${String(d.getMinutes()).padStart(2, '0')}`;
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
  title: { fontSize: 22, fontWeight: '700' },
  seg: { flexDirection: 'row', borderWidth: 1, borderRadius: 14, padding: 3, gap: 3 },
  segBtn: { minHeight: 48, paddingHorizontal: 14, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tool: { flexGrow: 1, flexBasis: 220 },
  toolS: { width: '48.5%', borderWidth: 1, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 10, gap: 1 },
  cardS: { borderRadius: 16, borderWidth: 1, padding: 10, gap: 6 },
  mixS: { height: 36, paddingHorizontal: 11, borderRadius: 10, borderWidth: 2, justifyContent: 'center' },
  body: { padding: 14, gap: 12, paddingBottom: 30 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 8 },
  kicker: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
  btn: { flex: 1, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  mix: { minHeight: 50, paddingHorizontal: 14, borderRadius: 12, borderWidth: 2, justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { width: '48.6%', borderRadius: 16, borderWidth: 1, padding: 10, gap: 6 },
  tileHead: { flexDirection: 'row', alignItems: 'center', minHeight: 40, gap: 6 },
  big: { flex: 1, minHeight: 36, maxHeight: 110, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  pause: { borderWidth: 2, borderRadius: 14, minHeight: 60, alignItems: 'center', justifyContent: 'center', gap: 2 },
});
