import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { disabledHint, runAction } from './actions/run.js';
import type { ActionItem } from './actions/template.js';
import { Footer, footerLayout } from './components/footer.js';
import type { Status } from './components/status-line.js';
import { Header } from './components/header.js';
import { formatIssue, type ConfigIssue } from './config/load.js';
import type { ConfigSource } from './config/source.js';
import type { DashConfig, TerminalConfig } from './config/schema.js';
import { terminalAdapter } from './terminal/index.js';
import type { TerminalAdapter } from './terminal/types.js';
import { cycleFocus, moveFocus, type Direction } from './grid/focus.js';
import { DEFAULT_THEME } from './theme/builtins.js';
import { ThemeProvider, useTheme } from './theme/context.js';
import { builtinCatalog, themeNames, type ThemeCatalog } from './theme/load.js';
import { Grid } from './grid/grid.js';
import { computeLayout } from './grid/layout.js';
import { staticProjectsStore, type ProjectsStore } from './projects/store.js';
import { createSystem, type WidgetSystem } from './system/system.js';
import { createDataContext } from './widgets/context.js';
import { widgetTypes as builtInTypes } from './widgets/registry.js';
import { createHost } from './widgets/requirements.js';
import { keyName, type WidgetMouseHandler } from './widgets/input.js';
import { clickTracker } from './mouse/clicks.js';
import { hintKeys, hitTest, shiftAreas, type WidgetArea } from './mouse/hit.js';
import type { MouseReport } from './mouse/parse.js';
import type { MouseSource } from './mouse/terminal.js';
import type { AnyWidgetDef, KeyHint } from './widgets/types.js';
import { StartWorkDialog, type DialogRequest } from './start-work/dialog.js';
import { startWork as runStartWork, type Decision } from './start-work/flow.js';
import { runProgram, type Runner } from './start-work/run.js';
import type { Story } from './start-work/story.js';
import type { Project } from './projects/load.js';
import { ControlError, type ControlHandler } from './control/protocol.js';
import type { ControlStarter } from './control/instance.js';
import {
  NOTICE_LEVELS,
  MAX_NOTICE_TTL_MS,
  NOTICE_TTL_MS,
  NoticeBanner,
  plainNotice,
  type Notice,
  type NoticeLevel,
} from './control/notice.js';
import type { WidgetState } from './grid/widget-body.js';
import { parseDuration } from './config/schema.js';

/** Fallbacks for streams that do not report a size (tests, some pipes). */
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
/** The header (with the status) and the footer take a line each. */
const CHROME_ROWS = 2;
/** The header, above the grid. */
const HEADER_ROWS = 1;

const QUIT: KeyHint = { key: 'q', label: 'quit' };
const GRID_HINTS: readonly KeyHint[] = [
  QUIT,
  { key: 'tab', label: 'next' },
  { key: 'r', label: 'refresh' },
  { key: 'R', label: 'reload config' },
  { key: 'T', label: 'theme' },
];

const CONTROL_COMMANDS = [
  'status',
  'focus',
  'zoom',
  'unzoom',
  'select',
  'refresh',
  'theme',
  'reload',
  'notify',
  'quit',
] as const;

const stringArg = (args: Record<string, unknown>, name: string): string => {
  const value = args[name];
  if (typeof value !== 'string' || value === '') {
    throw new ControlError('bad_args', `give the ${name}`);
  }
  return value;
};

type ConfigState = {
  /** The layout on screen; undefined when the config never loaded. */
  config?: DashConfig;
  themes: ThemeCatalog;
  /** The theme picked with `T`; cleared when a reload changes the config's own theme. */
  sessionTheme?: string;
  /** Problems from the last load: full-screen without a config, else a banner. */
  issues: ConfigIssue[];
  /** The widget types of the config on screen (built-in and user), when the source says. */
  widgetTypes?: readonly AnyWidgetDef[];
};

function loadState(source: ConfigSource, previous?: ConfigState): ConfigState {
  const result = source.load();
  return result.ok
    ? {
        config: result.config,
        themes: result.themes,
        widgetTypes: result.widgetTypes,
        issues: [],
        sessionTheme:
          result.config.theme === previous?.config?.theme ? previous?.sessionTheme : undefined,
      }
    : {
        config: previous?.config,
        themes: previous?.themes ?? builtinCatalog,
        widgetTypes: previous?.widgetTypes,
        sessionTheme: previous?.sessionTheme,
        issues: result.issues,
      };
}

function directionOf(
  input: string,
  key: { leftArrow: boolean; rightArrow: boolean; upArrow: boolean; downArrow: boolean },
): Direction | undefined {
  if (key.leftArrow || input === 'h') return 'left';
  if (key.rightArrow || input === 'l') return 'right';
  if (key.upArrow || input === 'k') return 'up';
  if (key.downArrow || input === 'j') return 'down';
  return undefined;
}

function ConfigErrors({ issues }: { issues: ConfigIssue[] }) {
  const ui = useTheme();
  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1}>
      <Text bold color={ui.color.error}>
        The config has {issues.length === 1 ? 'a problem' : `${issues.length} problems`}:
      </Text>
      {issues.map((issue, index) => (
        <Text key={index} color={ui.color.text}>
          {formatIssue(issue)}
        </Text>
      ))}
      <Text> </Text>
      <Text color={ui.color.muted} dimColor={ui.monochrome}>
        Fix the file and save it: dash reloads it. Press R to reload now, q to quit.
      </Text>
    </Box>
  );
}

function Banner({ issues, what = 'Config' }: { issues: readonly ConfigIssue[]; what?: string }) {
  const ui = useTheme();
  return (
    <Text color={ui.color.error} bold={ui.monochrome} wrap="truncate">
      {what} not applied: {formatIssue(issues[0]!)}
      {issues.length > 1 ? ` (+${issues.length - 1} more)` : ''}
    </Text>
  );
}

export type AppProps = {
  version: string;
  source: ConfigSource;
  widgetTypes?: readonly AnyWidgetDef[];
  /** No colors (NO_COLOR or --no-color). Defaults to whether NO_COLOR is set. */
  monochrome?: boolean;
  /** Makes the terminal adapter from the config's `terminal:` settings. Tests pass a fake. */
  terminal?: (settings: TerminalConfig) => TerminalAdapter;
  /** Environment for widget requirements and data. Defaults to process.env. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Operating system for widget requirements. Defaults to process.platform. */
  platform?: string;
  /** Opens links and copies for widgets. Tests pass a fake. */
  system?: WidgetSystem;
  /** The projects list (projects.yaml). Defaults to none. */
  projects?: ProjectsStore;
  /** Runs git and the picker agent for start work. Tests pass a fake. */
  run?: Runner;
  /** Remote control (`dash ctl`); left out, the dashboard has none. */
  control?: ControlStarter;
  /**
   * Looks for a newer dash and resolves with the footer hint (`0.4.0
   * available: npm i -g @rsbh/dash`), or undefined. Asked once, in the
   * background, unless the config says `updates.check: false`.
   */
  checkForUpdate?: () => Promise<string | undefined>;
  /** Mouse reports and the terminal's reporting; left out (or `--no-mouse`), dash ignores the mouse. */
  mouse?: MouseSource;
};

const DEFAULT_TERMINAL: TerminalConfig = { adapter: 'auto' };

export function App({
  version,
  source,
  widgetTypes: widgetTypesProp = builtInTypes,
  monochrome = (process.env.NO_COLOR ?? '') !== '',
  terminal = terminalAdapter,
  env = process.env,
  platform = process.platform,
  system: systemOverride,
  projects: projectsProp,
  run = runProgram,
  control,
  checkForUpdate,
  mouse,
}: AppProps) {
  const { exit } = useApp();
  const size = useWindowSize();
  const columns = size.columns || DEFAULT_COLUMNS;
  const rows = size.rows || DEFAULT_ROWS;

  const [state, setState] = useState<ConfigState>(() => loadState(source));
  const reloadConfig = useCallback(() => setState((s) => loadState(source, s)), [source]);
  useEffect(() => source.watch?.(reloadConfig), [source, reloadConfig]);

  // The projects file reloads on its own; an invalid save keeps the last list
  // and shows a banner, as the config does.
  const [projects] = useState(() => projectsProp ?? staticProjectsStore());
  const [projectIssues, setProjectIssues] = useState(() => projects.issues());
  useEffect(() => {
    const stopListening = projects.subscribe(() => setProjectIssues(projects.issues()));
    const stopWatching = projects.watch();
    return () => {
      stopListening();
      stopWatching();
    };
  }, [projects]);
  const reload = useCallback(() => {
    // `R` loads the user widgets again too, then the config.
    const prepared = source.prepare?.();
    if (prepared) void prepared.then(reloadConfig, reloadConfig);
    else reloadConfig();
    projects.reload();
  }, [source, reloadConfig, projects]);

  const { config, issues, themes, sessionTheme } = state;
  const widgetTypes = state.widgetTypes ?? widgetTypesProp;

  // A newer release, shown in the footer: checked once the config allows it.
  // The answer is kept even if `updates.check` is turned off meanwhile (the
  // footer hides it then); only closing the dashboard drops it.
  const [updateHint, setUpdateHint] = useState<string>();
  const updatesOn = config?.updates.check ?? false;
  const updateAsked = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!updatesOn || !checkForUpdate || updateAsked.current) return;
    updateAsked.current = true;
    void checkForUpdate().then(
      (hint) => {
        if (mounted.current) setUpdateHint(hint);
      },
      () => undefined,
    );
  }, [updatesOn, checkForUpdate]);

  // `T` picks a theme for this session only; see loadState for when it is forgotten.
  const configTheme = config?.theme ?? DEFAULT_THEME;
  const themeName =
    [sessionTheme, configTheme].find((n) => n && themes.themes.has(n)) ?? DEFAULT_THEME;
  const theme = themes.themes.get(themeName) ?? builtinCatalog.themes.get(DEFAULT_THEME)!;
  const cycleTheme = () => {
    const names = themeNames(themes);
    const next = names[(names.indexOf(themeName) + 1) % names.length] ?? DEFAULT_THEME;
    setState((s) => ({ ...s, sessionTheme: next }));
  };
  // A new adapter only when the terminal settings change, not on every config reload.
  const terminalSettings = JSON.stringify(config?.terminal ?? DEFAULT_TERMINAL);
  const adapter = useMemo(
    () => terminal(JSON.parse(terminalSettings) as TerminalConfig),
    [terminal, terminalSettings],
  );
  // Programs are looked up once per adapter, not on every render.
  const host = useMemo(() => createHost(env, adapter.id, platform), [env, adapter.id, platform]);
  const dataContext = useMemo(
    () => createDataContext(adapter, env, projects),
    [adapter, env, projects],
  );
  const system = useMemo(
    () => systemOverride ?? createSystem(env, platform),
    [systemOverride, env, platform],
  );
  const [status, setStatus] = useState<Status | undefined>();

  // A note from `dash ctl notify`, until its time is up.
  const [notice, setNotice] = useState<Notice & { ttlMs: number }>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(
      () => setNotice((now) => (now === notice ? undefined : now)),
      notice.ttlMs,
    );
    return () => clearTimeout(timer);
  }, [notice]);

  const configBanner = config !== undefined && issues.length > 0;
  const banner = configBanner || (config !== undefined && projectIssues.length > 0);
  const bodyHeight = Math.max(0, rows - CHROME_ROWS - (banner ? 1 : 0) - (notice ? 1 : 0));

  const [focusedId, setFocusedId] = useState<string | undefined>(config?.widgets[0]?.id);
  const ids = useMemo(() => config?.widgets.map((w) => w.id) ?? [], [config]);
  const focused = focusedId !== undefined && ids.includes(focusedId) ? focusedId : ids[0];
  // One widget over the whole body (`z`, `dash ctl zoom`); gone with its widget.
  const [zoomedId, setZoomedId] = useState<string | undefined>();
  const zoomed = zoomedId !== undefined && ids.includes(zoomedId) ? zoomedId : undefined;
  // Taken out of the config, it stays unzoomed should it come back.
  if (zoomedId !== undefined && config !== undefined && !ids.includes(zoomedId)) {
    setZoomedId(undefined);
  }
  const focusedDef = widgetTypes.find(
    (w) => w.type === config?.widgets.find((x) => x.id === focused)?.type,
  );

  const refreshers = useRef(new Map<string, () => void>());
  const registerRefresh = useCallback((id: string, fn: () => void) => {
    refreshers.current.set(id, fn);
    return () => {
      if (refreshers.current.get(id) === fn) refreshers.current.delete(id);
    };
  }, []);
  const selectors = useRef(new Map<string, (key: string) => boolean>());
  const registerSelect = useCallback((id: string, fn: (key: string) => boolean) => {
    selectors.current.set(id, fn);
    return () => {
      if (selectors.current.get(id) === fn) selectors.current.delete(id);
    };
  }, []);
  const widgetStates = useRef(new Map<string, WidgetState>());
  const reportState = useCallback((id: string, shown: WidgetState) => {
    widgetStates.current.set(id, shown);
  }, []);
  const [widgetHints, setWidgetHints] = useState<Record<string, readonly KeyHint[]>>({});
  const setKeyHints = useCallback(
    (id: string, hints: readonly KeyHint[]) => setWidgetHints((all) => ({ ...all, [id]: hints })),
    [],
  );
  const selections = useRef(new Map<string, ActionItem>());
  const setSelection = useCallback((id: string, item: ActionItem | undefined) => {
    if (item) selections.current.set(id, item);
    else selections.current.delete(id);
  }, []);

  // The widget taking text gets every key; see WidgetCtx.setTextEntry.
  // Also in a ref, read by the key handler: a key right after the one that
  // started text entry can arrive before the next render.
  const [textEntryId, setTextEntryId] = useState<string | undefined>();
  const textEntryNow = useRef<string | undefined>(undefined);
  const setTextEntry = useCallback((id: string, active: boolean) => {
    const current = textEntryNow.current;
    textEntryNow.current = active ? id : current === id ? undefined : current;
    setTextEntryId(textEntryNow.current);
  }, []);
  const readTextEntry = useCallback(() => textEntryNow.current, []);

  // Start work: one story at a time; its dialog takes the keys while open.
  const [dialog, setDialog] = useState<DialogRequest | undefined>();
  const starting = useRef<string | undefined>(undefined);
  const startWork = useCallback(
    (story: Story) => {
      if (!config) return;
      if (starting.current !== undefined) {
        setStatus({ tone: 'info', text: `Still starting ${starting.current}…` });
        return;
      }
      starting.current = story.identifier;
      const settings = config.startWork;
      const ask = <T,>(make: (resolve: (value: T) => void) => DialogRequest) =>
        new Promise<T>((resolve) =>
          setDialog(
            make((value) => {
              setDialog(undefined);
              resolve(value);
            }),
          ),
        );
      setStatus({ tone: 'info', text: `${story.identifier}: starting work…` });
      runStartWork(story, {
        adapter,
        projects: () => projects.projects(),
        config: settings,
        run,
        env,
        report: (text) => setStatus({ tone: 'info', text }),
        confirm: (proposal) =>
          ask<Decision | undefined>((resolve) => ({
            kind: 'confirm',
            proposal,
            projects: projects.projects(),
            agentFor: (project: Project) => project.agent ?? settings.defaultAgent,
            resolve,
          })),
        choose: (why, list) =>
          ask<Project | undefined>((resolve) => ({ kind: 'pick', why, projects: list, resolve })),
      })
        .then(
          (outcome) =>
            setStatus({
              tone: outcome.outcome === 'cancelled' ? 'info' : 'success',
              text: outcome.text,
            }),
          (error: unknown) =>
            setStatus({
              tone: 'error',
              text: error instanceof Error ? error.message : String(error),
            }),
        )
        .finally(() => {
          starting.current = undefined;
        });
    },
    [config, adapter, projects, run, env],
  );

  // The mouse: on unless the config turns it off. Reporting is on only while
  // dash shows, so the shell gets its clicks back on exit.
  const mouseOn = mouse !== undefined && (config?.mouse ?? true);
  useEffect(() => {
    if (!mouse || !mouseOn) return;
    mouse.setReporting(true);
    return () => mouse.setReporting(false);
  }, [mouse, mouseOn]);
  const widgetAreas = useRef<readonly WidgetArea[]>([]);
  const reportAreas = useCallback((areas: readonly WidgetArea[]) => {
    widgetAreas.current = areas;
  }, []);
  const mouseHandlers = useRef(new Map<string, WidgetMouseHandler>());
  const registerMouse = useCallback((id: string, handler: WidgetMouseHandler) => {
    mouseHandlers.current.set(id, handler);
    return () => {
      if (mouseHandlers.current.get(id) === handler) mouseHandlers.current.delete(id);
    };
  }, []);
  // Enter for a widget a click just focused: sent once that focus is on screen,
  // so the widget's own key handler (not the one focused before) gets it.
  const enterFor = useRef<{ id: string; still?: () => boolean } | undefined>(undefined);
  const [, setEnterAsked] = useState(0);
  const pressEnter = useCallback((id: string, still?: () => boolean) => {
    enterFor.current = { id, still };
    setEnterAsked((n) => n + 1);
  }, []);
  const clicks = useRef(clickTracker());

  useEffect(() => {
    const asked = enterFor.current;
    if (asked === undefined) return;
    enterFor.current = undefined;
    if (asked.id === focused && dialog === undefined) mouse?.press('\r', asked.still);
  });

  const focusedWidget = config?.widgets.find((w) => w.id === focused);
  const bindings = Object.entries(focusedWidget?.actions ?? {});
  const runBound = (actionName: string) => {
    const action = config?.actions[actionName];
    if (!action || focused === undefined) return;
    const item = selections.current.get(focused) ?? {};
    setStatus({ tone: 'info', text: `${actionName}…` });
    runAction(actionName, action, item, adapter).then(
      (text) => setStatus({ tone: 'success', text }),
      (error: unknown) =>
        setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) }),
    );
  };

  useInput((input, key) => {
    if (dialog) return;
    if (textEntryNow.current !== undefined && textEntryNow.current === focused) return;
    if (key.escape && zoomed !== undefined) return setZoomedId(undefined);
    if (input === 'q' || key.escape) return exit();
    if (input === 'R') return reload();
    if (input === 'T') return cycleTheme();
    if (!config) return;
    const name = keyName(input, key);
    const bound = name === undefined ? undefined : focusedWidget?.actions?.[name];
    if (bound !== undefined) return runBound(bound);
    if (input === 'z') return setZoomedId(zoomed === undefined ? focused : undefined);
    if (input === 'r')
      return focused === undefined ? undefined : refreshers.current.get(focused)?.();
    // Zoomed, the one widget on screen keeps the focus.
    if (zoomed !== undefined) return;
    if (key.tab) return setFocusedId(cycleFocus(ids, focused, key.shift ? -1 : 1));
    if (focusedDef?.capturesArrows) return;
    const direction = directionOf(input, key);
    if (direction) {
      const layout = computeLayout(config.grid, config.widgets, {
        width: columns,
        height: bodyHeight,
      });
      setFocusedId(moveFocus(layout, focused, direction));
    }
  });

  /** One `dash ctl` command, through the same state the keys change. */
  const handleControl: ControlHandler = (cmd, args) => {
    const widgetArg = (required: boolean): string | undefined => {
      const id = args.widget;
      if (id === undefined && !required) return undefined;
      if (typeof id === 'string' && ids.includes(id)) return id;
      throw new ControlError(
        'unknown_widget',
        `No widget ${typeof id === 'string' ? id : '(none given)'}` +
          (ids.length > 0 ? `. Widgets: ${ids.join(', ')}` : ': the config has none loaded'),
      );
    };
    switch (cmd) {
      case 'status':
        return {
          theme: themeName,
          focused: focused ?? null,
          zoomed: zoomed ?? null,
          grid: config ? config.grid : null,
          size: { columns, rows },
          widgets: (config?.widgets ?? []).map((w) => ({
            id: w.id,
            type: w.type,
            title: w.title ?? widgetTypes.find((d) => d.type === w.type)?.title ?? w.type,
            state: widgetStates.current.get(w.id) ?? 'loading',
            position: w.position,
          })),
          issues: [...issues, ...projectIssues].map(formatIssue),
        };
      case 'focus': {
        const id = widgetArg(true)!;
        setFocusedId(id);
        if (zoomed !== undefined && zoomed !== id) setZoomedId(id);
        return { focused: id };
      }
      case 'zoom': {
        const id = widgetArg(false) ?? focused;
        if (id === undefined)
          throw new ControlError('unknown_widget', 'There is no widget to zoom');
        setFocusedId(id);
        setZoomedId(id);
        return { zoomed: id };
      }
      case 'unzoom':
        setZoomedId(undefined);
        return { zoomed: null };
      case 'select': {
        const id = widgetArg(true)!;
        const key = stringArg(args, 'key');
        setFocusedId(id);
        if (zoomed !== undefined && zoomed !== id) setZoomedId(id);
        const select = selectors.current.get(id);
        if (!select) {
          const shown = widgetStates.current.get(id) ?? 'loading';
          throw new ControlError(
            'cannot_select',
            shown === 'ready'
              ? `${id} has no rows to select`
              : `${id} has nothing to select while it is ${shown === 'needs' ? 'missing what it needs' : shown}`,
          );
        }
        if (!select(key)) throw new ControlError('not_found', `${id} has no ${key}`);
        return { widget: id, selected: key };
      }
      case 'refresh': {
        const id = widgetArg(false);
        const targets = id === undefined ? ids : [id];
        const refreshed = targets.filter((t) => {
          const reloadOne = refreshers.current.get(t);
          reloadOne?.();
          return reloadOne !== undefined;
        });
        return { refreshed };
      }
      case 'theme': {
        const name = stringArg(args, 'name');
        if (!themes.themes.has(name)) {
          throw new ControlError(
            'unknown_theme',
            `No theme ${name}. Themes: ${themeNames(themes).join(', ')}`,
          );
        }
        setState((s) => ({ ...s, sessionTheme: name }));
        return { theme: name };
      }
      case 'reload':
        reload();
        return { reloaded: true };
      case 'notify': {
        const body = plainNotice(stringArg(args, 'text'));
        if (body === '')
          throw new ControlError(
            'bad_args',
            'the text is empty once control characters are removed',
          );
        const level = args.level ?? 'info';
        if (!NOTICE_LEVELS.includes(level as NoticeLevel)) {
          throw new ControlError('bad_args', `the level is one of ${NOTICE_LEVELS.join(', ')}`);
        }
        const ttl = args.ttl;
        const ttlMs =
          ttl === undefined
            ? NOTICE_TTL_MS
            : typeof ttl === 'string' || typeof ttl === 'number'
              ? parseDuration(ttl)
              : undefined;
        if (ttlMs === undefined) {
          throw new ControlError('bad_args', 'the ttl is a duration such as 10s or 2m');
        }
        // Timers cut longer waits short (past about 24.8 days they fire at once).
        if (ttlMs > MAX_NOTICE_TTL_MS) {
          throw new ControlError('bad_args', 'the ttl is at most 24h');
        }
        setNotice({ text: body, level: level as NoticeLevel, ttlMs });
        return { shown: body, level, ttlMs };
      }
      case 'quit':
        return { quitting: true, afterReply: exit };
      default:
        throw new ControlError(
          'unknown_command',
          `dash does not know ${cmd}. Commands: ${CONTROL_COMMANDS.join(', ')}`,
        );
    }
  };
  // The server lives as long as the dashboard; requests use what is on screen now.
  const controlRef = useRef(handleControl);
  useEffect(() => {
    controlRef.current = handleControl;
  });
  useEffect(() => {
    if (!control) return;
    return control(
      (cmd, args) => controlRef.current(cmd, args),
      adapter,
      (message) => setStatus({ tone: 'error', text: `Remote control is off: ${message}` }),
    );
  }, [control, adapter]);

  const hints = config
    ? [
        ...GRID_HINTS,
        ...bindings.map(([key, actionName]) => {
          const action = config.actions[actionName];
          return {
            key,
            label: actionName,
            disabled: action ? disabledHint(action, adapter) : undefined,
          };
        }),
        // The widget's own hint for a key an action took would describe a key that
        // no longer does that.
        ...(
          (focused === undefined ? undefined : widgetHints[focused]) ??
          focusedDef?.keyHints ??
          []
        ).filter((hint) => !Object.hasOwn(focusedWidget?.actions ?? {}, hint.key)),
        // Last: on a narrow screen the widget's own keys matter more.
        { key: 'z', label: zoomed === undefined ? 'zoom' : 'unzoom' },
      ]
    : [QUIT, { key: 'R', label: 'reload config' }, { key: 'T', label: 'theme' }];

  const footerAside = updatesOn ? updateHint : undefined;

  /** One mouse report: a click on a hint, a title or a widget, or a wheel turn over one. */
  const handleMouse = (report: MouseReport) => {
    if (!mouseOn) return;
    const screen = {
      areas: shiftAreas(widgetAreas.current, HEADER_ROWS + (banner ? 1 : 0)),
      footerRow: rows - 1,
      hints: footerLayout(hints, columns, footerAside).placed,
    };
    // The grid ignores the mouse while a widget takes text or a dialog is open.
    const gridBlocked = !config || dialog !== undefined || textEntryNow.current !== undefined;
    if (report.kind === 'wheel') {
      if (gridBlocked || (report.direction !== 'up' && report.direction !== 'down')) return;
      const hit = hitTest(screen, report.x, report.y);
      if (hit.kind === 'none' || hit.kind === 'hint') return;
      const at = hit.kind === 'content' ? { x: hit.x, y: hit.y } : { x: -1, y: -1 };
      mouseHandlers.current.get(hit.id)?.(
        { kind: 'wheel', direction: report.direction, ...at },
        { pressEnter: (still) => pressEnter(hit.id, still) },
      );
      return;
    }
    const click = clicks.current(report);
    if (!click) return;
    const hit = hitTest(screen, click.x, click.y);
    if (hit.kind === 'hint') {
      const keys = hit.hint.disabled === undefined ? hintKeys(hit.hint.key) : undefined;
      if (keys !== undefined) mouse?.press(keys);
      return;
    }
    if (gridBlocked || hit.kind === 'none') return;
    setFocusedId(hit.id);
    if (hit.kind === 'title' && click.kind === 'double') {
      setZoomedId(zoomed === undefined ? hit.id : undefined);
    }
    if (hit.kind === 'content') {
      mouseHandlers.current.get(hit.id)?.(
        { kind: click.kind, x: hit.x, y: hit.y },
        { pressEnter: (still) => pressEnter(hit.id, still) },
      );
    }
  };
  const mouseRef = useRef(handleMouse);
  useEffect(() => {
    mouseRef.current = handleMouse;
  });
  useEffect(() => mouse?.onMouse((report) => mouseRef.current(report)), [mouse]);

  return (
    <ThemeProvider name={themeName} theme={theme} monochrome={monochrome}>
      <Box flexDirection="column" width={columns} height={rows}>
        <Header version={version} width={columns} terminal={adapter.id} status={status} />
        {configBanner ? (
          <Banner issues={issues} />
        ) : banner ? (
          <Banner issues={projectIssues} what="Projects" />
        ) : null}
        {config ? (
          <Grid
            config={config}
            width={columns}
            height={bodyHeight}
            focusedId={focused}
            widgetTypes={widgetTypes}
            host={host}
            dataContext={dataContext}
            system={system}
            registerRefresh={registerRefresh}
            registerSelect={registerSelect}
            reportState={reportState}
            zoomedId={zoomed}
            setKeyHints={setKeyHints}
            setSelection={setSelection}
            textEntryId={textEntryId}
            textEntryNow={readTextEntry}
            setTextEntry={setTextEntry}
            startWork={startWork}
            inputBlocked={dialog !== undefined}
            reportAreas={reportAreas}
            registerMouse={mouseOn ? registerMouse : undefined}
            pressEnter={mouseOn ? pressEnter : undefined}
            overlay={
              dialog
                ? {
                    node: <StartWorkDialog request={dialog} width={columns} />,
                    width: Math.min(80, columns),
                  }
                : undefined
            }
          />
        ) : (
          <ConfigErrors issues={issues} />
        )}
        {notice ? <NoticeBanner notice={notice} width={columns} /> : null}
        <Footer hints={hints} width={columns} aside={footerAside} />
      </Box>
    </ThemeProvider>
  );
}
