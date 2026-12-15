import { fill } from '../actions/template.js';
import { clip, type Story } from './story.js';

/** The agent's first message: the template with the story filled in. */
export function renderPrompt(
  template: string,
  story: Story,
  context: { branch: string; project: string },
): string {
  return fill(template, {
    identifier: story.identifier,
    title: story.title,
    description: clip(story.description),
    url: story.url,
    branch: context.branch,
    project: context.project,
    source: story.source,
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
