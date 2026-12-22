// Kubernetes panel: the polled snapshot as cluster columns or one of four graphs.
// The backend poller owns freshness; this view re-reads the in-memory snapshot.
import { useEffect, useMemo, useState } from "react";
import { Button, ErrorNote, getPluginSettings, getProjects, type PanelProps, type Project, Select, SidebarColumn, timeAgo } from "@trame/web-api";
import { type Health, health, isSystem, type Snapshot, unhealthy } from "../model.ts";
import { IS_VALUES, matches, parseQuery, type Qualifier } from "./search.ts";
import Search from "./Search.tsx";
import { addGroup, getState, loadPref, refreshState, savePref } from "./api.ts";
import { buildGraph, type GraphView, HEALTH_COLOR, HEALTH_LABEL, type Ref } from "./graph-model.ts";
import Columns from "./Columns.tsx";
import Contexts, { type Picked } from "./Contexts.tsx";
import Detail from "./Detail.tsx";
import Graph from "./Graph.tsx";
import { type Layout, LAYOUTS } from "./graph-forces.ts";
import Side from "./Side.tsx";

type View = "columns" | GraphView;
const VIEWS: { id: View; label: string; title: string }[] = [
  { id: "columns", label: "Columns", title: "One column per cluster" },
  { id: "infra", label: "Infra", title: "Cluster → namespace → workload; distance grows with time since rollout" },
  { id: "apps", label: "Apps", title: "Apps shared across clusters; yellow = version differs from the latest rollout" },
  { id: "traffic", label: "Traffic", title: "Hosts → workloads → what their env points at" },
  { id: "capacity", label: "Capacity", title: "Cluster → node → pod; loose red pods are unscheduled" },
];
const STATE_POLL_MS = 15_000;

const pill = (on: boolean) =>
  `rounded-md border px-2 py-0.5 text-[11.5px] ${on ? "border-copper text-copper" : "border-chipline text-ink-soft hover:border-ink-muted"}`;

export function K8sPanel({ onOpenSettings, column }: Pick<PanelProps, "onOpenSettings" | "column">) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>(() => loadPref("view", "columns"));
  const [hidden, setHidden] = useState<string[]>(() => loadPref("hidden", []));
  const [layout, setLayout] = useState<Layout>(() => loadPref("layout", "radial"));
  const [system, setSystem] = useState<boolean>(() => loadPref("system", false));
  const [issues, setIssues] = useState(false);
  const [onlyHealth, setOnlyHealth] = useState<Health | null>(null);
  const [onlyGroup, setOnlyGroup] = useState<string | null>(() => loadPref<string | null>("group", null));
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Ref | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [filed, setFiled] = useState<Record<string, string>>({}); // context → project id
  const [picking, setPicking] = useState(false);

  useEffect(() => savePref("view", view), [view]);
  useEffect(() => savePref("hidden", hidden), [hidden]);
  useEffect(() => savePref("layout", layout), [layout]);
  useEffect(() => savePref("system", system), [system]);
  useEffect(() => savePref("group", onlyGroup), [onlyGroup]);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getState().then((s) => alive && (setSnap(s), setError(null))).catch((e: Error) => alive && setError(e.message));
    void load();
    const t = setInterval(load, STATE_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    void getProjects().then(setProjects).catch(() => {});
    void getPluginSettings("k8s").then((s) => setFiled((s.projects ?? {}) as Record<string, string>)).catch(() => {});
  }, []);
  // a new context is polled right away, so its column does not wait for the next poll
  const onPicked = (p: Picked) => {
    setFiled(p.projects);
    refreshState().then(setSnap).catch((e: Error) => setError(e.message));
  };
  const projectOf = (context: string) => projects.find((p) => p.id === filed[context]) ?? null;
  const picker = picking && <Contexts projects={projects} onChange={onPicked} onClose={() => setPicking(false)} />;

  const refresh = () => {
    setBusy(true);
    refreshState().then(setSnap).catch((e: Error) => setError(e.message)).finally(() => setBusy(false));
  };

  const all = useMemo(() => snap?.clusters.flatMap((c) => c.workloads) ?? [], [snap]);
  const groups = useMemo(() => [...new Set(all.map((w) => w.group).filter((g): g is string => !!g))].sort(), [all]);
  // a remembered group that no longer exists filters nothing
  const group = onlyGroup && groups.includes(onlyGroup) ? onlyGroup : null;
  const clusters = useMemo(() => snap?.clusters.filter((c) => !hidden.includes(c.context)) ?? [], [snap, hidden]);
  const terms = useMemo(() => parseQuery(query), [query]);
  // a graph node double-clicked: its term joins the query once
  const addTerm = (term: string) => setQuery((q) => (q.split(/\s+/).join(" ").includes(term) ? q : `${q.trim()} ${term}`.trim()));
  // what the search can complete a qualifier with, from everything polled
  const values = useMemo(() => {
    const by: Record<Qualifier, string[]> = {
      cluster: snap?.clusters.map((c) => c.context) ?? [],
      ns: all.map((w) => w.ns),
      group: groups,
      kind: all.map((w) => w.kind),
      image: all.flatMap((w) => w.images.map((i) => i.replace(/@.*$/, "").replace(/:[^/:]+$/, ""))),
      host: all.flatMap((w) => w.hosts),
      tech: all.flatMap((w) => w.tech),
      is: IS_VALUES,
    };
    return (field: Qualifier) => [...new Set(by[field])].sort();
  }, [snap, all, groups]);
  // everything but the group filter, so a group's count is what picking it shows
  const base = useMemo(
    () => clusters.flatMap((c) => c.workloads).filter((w) => (system || !isSystem(w.ns)) && (!issues || unhealthy(w)) && matches(w, terms)),
    [clusters, system, issues, terms],
  );
  const filtered = useMemo(() => (group ? base.filter((w) => w.group === group) : base), [base, group]);
  // legend counts cover the other filters, so a state's count is what clicking it shows
  const healthCount = useMemo(() => {
    const n: Partial<Record<Health, number>> = {};
    for (const w of filtered) n[health(w)] = (n[health(w)] ?? 0) + 1;
    return n;
  }, [filtered]);
  const shown = useMemo(
    () => (onlyHealth ? filtered.filter((w) => health(w) === onlyHealth) : filtered),
    [filtered, onlyHealth],
  );
  const graph = useMemo(() => (view === "columns" ? null : buildGraph(view, clusters, shown)), [view, clusters, shown]);

  if (!snap) {
    return error
      ? <ErrorNote className="m-4">Cannot reach the plugin: {error}</ErrorNote>
      : <div className="p-4 text-[12px] text-ink-muted">Loading…</div>;
  }
  if (!snap.configured) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[12.5px] text-ink-muted">
        <span className="text-[22px] text-copper">⎈</span>
        <span>No kube context selected yet.</span>
        <Button variant="primary" onClick={() => setPicking(true)}>
          Choose clusters
        </Button>
        {picker}
      </div>
    );
  }

  const bad = all.filter(unhealthy).length;
  const toggleCluster = (context: string) =>
    setHidden((h) => (h.includes(context) ? h.filter((x) => x !== context) : [...h, context]));
  // the host's sidebar column takes the view, cluster, group and toggle choices; without one they stay toolbar pills
  const side = column && (
    <SidebarColumn column={column}>
      <Side
        clusters={snap.clusters}
        hidden={hidden}
        onToggleCluster={toggleCluster}
        clusterCount={(context) => shown.filter((w) => w.cluster === context).length}
        projectOf={projectOf}
        onPickClusters={() => setPicking(true)}
        groups={groups}
        group={group}
        onGroup={setOnlyGroup}
        groupCount={(g) => (g ? base.filter((w) => w.group === g) : base).length}
        system={system}
        onSystem={() => setSystem(!system)}
        issues={issues}
        onIssues={() => setIssues(!issues)}
        bad={bad}
        workloads={all}
        onAddGroup={async (name, patterns) => {
          const { dropped } = await addGroup(name, patterns);
          // groups resolve per /state request, so a re-read shows the new one
          setSnap(await getState());
          if (!dropped.length) setOnlyGroup(name);
          return dropped;
        }}
      />
    </SidebarColumn>
  );
  const pills = !column && (
    <>
      <button type="button" onClick={() => setPicking(true)} className={pill(false)} title="Choose the kube contexts to poll">
        + clusters
      </button>
      {snap.clusters.map((c) => {
        const on = !hidden.includes(c.context);
        return (
          <button
            key={c.context}
            type="button"
            onClick={() => toggleCluster(c.context)}
            className={pill(on)}
            title={c.error ?? undefined}
          >
            {c.error && <span className="text-blocked">! </span>}
            {c.context}
          </button>
        );
      })}
      {groups.map((g) => (
        <button
          key={g}
          type="button"
          onClick={() => setOnlyGroup(group === g ? null : g)}
          className={pill(group === g)}
          title={`Only the ${g} group`}
        >
          ◆ {g}
        </button>
      ))}
      <button type="button" onClick={() => setSystem(!system)} className={pill(system)} title="Show kube-system, cert-manager, argocd, …">
        system ns
      </button>
      <button type="button" onClick={() => setIssues(!issues)} className={pill(issues)} title="Only degraded and down workloads">
        issues{bad ? ` · ${bad}` : ""}
      </button>
    </>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {side}
      {picker}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
      <div className="mr-2 flex overflow-hidden rounded-md border border-chipline">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            title={v.title}
            onClick={() => setView(v.id)}
            className={`px-2 py-0.5 text-[11.5px] ${view === v.id ? "bg-active-row text-copper" : "text-ink-soft hover:text-ink"}`}
          >
            {v.label}
          </button>
        ))}
      </div>
        {pills}
        <Search value={query} onChange={setQuery} values={values} />
        <span className="ml-auto flex items-center gap-1.5 text-[10.5px] text-ink-muted">
          {snap.polledAt && <span>{timeAgo(snap.polledAt)}</span>}
          <Button size="sm" onClick={refresh} disabled={busy} title="Poll the clusters now">
            {busy ? "…" : "↻"}
          </Button>
          <Button size="sm" onClick={onOpenSettings} title="Settings">
            {/* lucide sliders-horizontal: the ⚙︎ glyph renders as an emoji on some fonts */}
            <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4" />
            </svg>
          </Button>
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        {view === "columns"
          ? <Columns clusters={clusters} workloads={shown} onSelect={setSelected} />
          : <Graph graph={graph!} viewKey={`${view}:${layout}`} layout={layout} onSelect={setSelected} onFilter={addTerm} />}
        {view !== "columns" && (
          <div className={`absolute top-2.5 z-10 ${selected ? "right-[340px]" : "right-4"}`} title="Graph layout">
            <Select
              value={layout}
              options={LAYOUTS.map((l) => ({ value: l.id, label: l.label }))}
              onChange={(v) => setLayout(v as Layout)}
              // wide enough for its popover, which takes the trigger's width
              className="w-[132px] rounded-md border border-chipline bg-panel px-2 py-0.5 text-[11px] text-ink-soft outline-none hover:text-ink focus:border-copper"
            />
          </div>
        )}
        {selected && (
          <Detail selected={selected} clusters={snap.clusters} workloads={all} onSelect={setSelected} onClose={() => setSelected(null)} />
        )}
      </div>
      <div className="flex flex-wrap gap-3 border-t border-line px-3 py-1.5 text-[10.5px] text-ink-muted">
        {(Object.keys(HEALTH_LABEL) as (keyof typeof HEALTH_LABEL)[]).map((h) => (
          <button
            key={h}
            type="button"
            onClick={() => setOnlyHealth(onlyHealth === h ? null : h)}
            title={onlyHealth === h ? "Show every state" : `Only ${HEALTH_LABEL[h].toLowerCase()}`}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1 -mx-1 ${
              onlyHealth === h ? "bg-active-row text-copper" : onlyHealth ? "opacity-50 hover:opacity-100" : "hover:text-ink"
            }`}
          >
            <span
              className="inline-block size-[7px] rounded-full"
              style={h === "zero" ? { boxShadow: `inset 0 0 0 1.5px ${HEALTH_COLOR[h]}` } : { background: HEALTH_COLOR[h] }}
            />
            {HEALTH_LABEL[h]}
            <span className="tabular-nums text-ink-muted/80">{healthCount[h] ?? 0}</span>
          </button>
        ))}
        {view !== "columns" && <span className="whitespace-nowrap">scroll to zoom · drag · click to peek · double-click to filter</span>}
        <span className="ml-auto whitespace-nowrap">{shown.length} workloads</span>
      </div>
    </div>
  );
}
