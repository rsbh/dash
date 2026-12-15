import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { Project } from '../projects/load.js';
import { useTheme } from '../theme/context.js';
import type { Decision, Proposal } from './flow.js';

/** What the flow asks the person: to confirm a proposal, or to pick a project. */
export type DialogRequest =
  | {
      kind: 'confirm';
      proposal: Proposal;
      projects: readonly Project[];
      /** The agent a project would run, for when the person picks another project. */
      agentFor: (project: Project) => string;
      resolve: (decision: Decision | undefined) => void;
    }
  | {
      kind: 'pick';
      why: string;
      projects: readonly Project[];
      resolve: (project: Project | undefined) => void;
    };

/** Projects matching `query` (its letters in order, in the id or name), best first. */
export function filterProjects(projects: readonly Project[], query: string): Project[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...projects];
  const score = (text: string) => {
    let at = -1;
    let gaps = 0;
    for (const c of q) {
      const next = text.indexOf(c, at + 1);
      if (next === -1) return undefined;
      gaps += next - at - 1;
      at = next;
    }
    return (text.startsWith(q) ? 0 : 1000) + gaps;
  };
  return projects
    .map((project) => ({
      project,
      score: Math.min(
        score(project.id.toLowerCase()) ?? Infinity,
        score(project.name.toLowerCase()) ?? Infinity,
      ),
    }))
    .filter((m) => m.score !== Infinity)
    .toSorted((a, b) => a.score - b.score)
    .map((m) => m.project);
}

type Mode = 'confirm' | 'pick' | 'branch';

const CONFIRM_KEYS = 'enter start · p project · b branch · esc cancel';
const PICK_KEYS = 'type to filter · ↑/↓ choose · enter pick · esc back';
const BRANCH_KEYS = 'type the name · enter keep · esc undo';

/** The start-work dialog, drawn over the grid at `width` cells; it takes every key while open. */
export function StartWorkDialog({ request, width }: { request: DialogRequest; width: number }) {
  const ui = useTheme();
  const confirming = request.kind === 'confirm';
  const [mode, setMode] = useState<Mode>(confirming ? 'confirm' : 'pick');
  const [project, setProject] = useState<Project | undefined>(
    confirming ? request.proposal.project : undefined,
  );
  const [branch, setBranch] = useState(confirming ? request.proposal.branch : '');
  const [draft, setDraft] = useState(branch);
  const [filter, setFilter] = useState('');
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState(false);

  const matches = filterProjects(request.projects, filter);
  const at = Math.min(index, Math.max(0, matches.length - 1));

  const finish = (answer: () => void) => {
    if (done) return;
    setDone(true);
    answer();
  };

  useInput((input, key) => {
    if (done) return;
    if (mode === 'branch') {
      if (key.escape) return setMode('confirm');
      if (key.return) {
        if (draft.trim()) setBranch(draft.trim());
        return setMode('confirm');
      }
      if (key.backspace || key.delete) return setDraft((d) => d.slice(0, -1));
      if (input && !key.ctrl && !key.meta && !/\s/.test(input)) setDraft((d) => d + input);
      return;
    }
    if (mode === 'pick') {
      if (key.escape) {
        if (confirming) return setMode('confirm');
        return finish(() => request.resolve(undefined));
      }
      if (key.upArrow) return setIndex(Math.max(0, at - 1));
      if (key.downArrow) return setIndex(Math.min(matches.length - 1, at + 1));
      if (key.return) {
        const chosen = matches[at];
        if (!chosen) return;
        if (!confirming) return finish(() => request.resolve(chosen));
        setProject(chosen);
        return setMode('confirm');
      }
      if (key.backspace || key.delete) {
        setIndex(0);
        return setFilter((f) => f.slice(0, -1));
      }
      if (input && !key.ctrl && !key.meta) {
        setIndex(0);
        setFilter((f) => f + input);
      }
      return;
    }
    if (!confirming) return;
    if (key.escape) return finish(() => request.resolve(undefined));
    if (key.return) return finish(() => request.resolve({ project: project!, branch }));
    if (input === 'p') {
      setFilter('');
      setIndex(Math.max(0, request.projects.indexOf(project!)));
      return setMode('pick');
    }
    if (input === 'b') {
      setDraft(branch);
      return setMode('branch');
    }
  });

  const inner = Math.max(10, Math.min(76, width - 4));
  // Every cell inside the border is drawn here, blanks too: Ink does not paint
  // padding, so whatever is behind the dialog would show through it.
  const pad = (text: string) =>
    ` ${text.length > inner ? `${text.slice(0, inner - 1)}…` : text.padEnd(inner)} `;
  const muted = { color: ui.color.muted, dimColor: ui.monochrome };
  const lines: { text: string; tone?: 'title' | 'muted' | 'selected' | 'accent' }[] = [];

  if (mode === 'pick') {
    lines.push({
      text: request.kind === 'pick' ? request.why : 'Pick another project',
      tone: 'title',
    });
    lines.push({ text: `› ${filter}`, tone: 'accent' });
    const shown = matches.slice(Math.max(0, at - 7), Math.max(0, at - 7) + 8);
    if (shown.length === 0) lines.push({ text: '  No project matches', tone: 'muted' });
    for (const p of shown) {
      lines.push({
        text: `${p === matches[at] ? '›' : ' '} ${p.id}  ${p.name}  ${p.repo}`,
        tone: p === matches[at] ? 'selected' : undefined,
      });
    }
    lines.push({ text: PICK_KEYS, tone: 'muted' });
  } else if (confirming) {
    const { story, reason } = request.proposal;
    lines.push({ text: `Start work on ${story.identifier}`, tone: 'title' });
    lines.push({ text: story.title });
    lines.push({ text: '' });
    lines.push({ text: `Project  ${project!.id} (${project!.path})` });
    lines.push({
      text: `Branch   ${mode === 'branch' ? `${draft}▏` : branch}`,
      tone: mode === 'branch' ? 'accent' : undefined,
    });
    lines.push({ text: `Agent    ${request.agentFor(project!)}` });
    lines.push({
      text: `Why      ${project === request.proposal.project ? reason : 'picked by you'}`,
      tone: 'muted',
    });
    lines.push({ text: '' });
    lines.push({ text: mode === 'branch' ? BRANCH_KEYS : CONFIRM_KEYS, tone: 'muted' });
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={ui.color.accent} width={inner + 4}>
      {lines.map((line, i) => (
        <Text
          key={i}
          bold={line.tone === 'title'}
          {...(line.tone === 'muted' ? muted : {})}
          color={
            line.tone === 'accent'
              ? ui.color.accent
              : line.tone === 'selected'
                ? ui.color.selectionFg
                : line.tone === 'muted'
                  ? ui.color.muted
                  : ui.color.text
          }
          backgroundColor={line.tone === 'selected' ? ui.color.selectionBg : undefined}
          inverse={line.tone === 'selected' && ui.monochrome}
        >
          {pad(line.text)}
        </Text>
      ))}
    </Box>
  );
}
