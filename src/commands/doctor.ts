import { homedir } from 'node:os';
import { defineCommand } from '../cli/command.js';
import { findConfig } from '../config/paths.js';
import { fileConfigSource, widgetsDir } from '../config/source.js';
import { loadUserWidgets } from '../user-widgets/load.js';
import { findProjects, loadProjects } from '../projects/load.js';
import { formatDoctor, runDoctor } from '../install/doctor.js';
import { runningFrom } from '../install/method.js';
import { installedSkill, userSkillDir } from '../skill/install.js';
import { findProgram, runFile } from '../terminal/exec.js';
import { version } from '../version.js';

export default defineCommand({
  name: 'doctor',
  summary: 'Check the install, config and integrations, with a fix for each problem',
  usage: 'dash doctor [--json]',
  examples: ['dash doctor', 'dash doctor --json'],
  run: async ({ shared, env }) => {
    const location = findConfig({ explicit: shared.config, env });
    const source = fileConfigSource(location);
    const checks = await runDoctor({
      version,
      running: await runningFrom(),
      env,
      nodeVersion: process.versions.node,
      findProgram: (command) => findProgram(command, env),
      run: (bin, args) => runFile(bin, args, { env }),
      config: {
        location,
        prepare: () => source.prepare?.() ?? Promise.resolve(),
        load: () => source.load(),
      },
      userWidgets: async () => {
        const dir = widgetsDir(location);
        const loaded = await loadUserWidgets(dir);
        return { dir, count: loaded.widgets.length, problems: loaded.problems };
      },
      skill: () => installedSkill(userSkillDir(env.HOME || homedir())),
      projects: () => {
        const found = findProjects(location, { explicit: shared.projects });
        const loaded = loadProjects(found);
        if (!loaded.ok) return loaded;
        return {
          ok: true,
          count: loaded.projects.length,
          path: found.kind === 'file' ? found.path : undefined,
        };
      },
    });
    const ok = !checks.some((c) => c.status === 'error');
    return { text: formatDoctor(checks), data: { ok, checks }, exitCode: ok ? 0 : 1 };
  },
});
