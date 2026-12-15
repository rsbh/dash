import { ControlError, dashAnswers } from './protocol.js';
import { listInstances, socketPath, type Instance } from './registry.js';

/**
 * The registered dashboards that answer `hello` on their socket, newest
 * first. A live pid is not enough: after a crash the system may give it to
 * another program.
 */
export async function answeringInstances(dir: string): Promise<Instance[]> {
  const instances = listInstances(dir);
  const answers = await Promise.all(instances.map((i) => dashAnswers(socketPath(dir, i.id))));
  return instances.filter((_, n) => answers[n]);
}

export type Where = {
  /** `--instance`: this one, or an error. */
  explicit?: string;
  /** The caller's window (Rex) or tab (Herdr), when it runs in one. */
  group?: string;
  adapter?: string;
};

/**
 * The instance a command goes to: `--instance` when given; else the newest in
 * the caller's window or tab; else the newest of all. `instances` is newest
 * first, as listInstances returns it.
 */
export function pickInstance(instances: readonly Instance[], where: Where = {}): Instance {
  if (where.explicit !== undefined) {
    const found = instances.find((i) => i.id === where.explicit);
    if (found) return found;
    throw new ControlError(
      'unknown_instance',
      `No running dash ${where.explicit}` +
        (instances.length > 0
          ? ` (running: ${instances.map((i) => i.id).join(', ')})`
          : ': none is running'),
    );
  }
  const chosen = instanceHere(instances, where) ?? instances[0];
  if (!chosen) {
    throw new ControlError('no_instance', 'No dash is running: open one beside you with dash pane');
  }
  return chosen;
}

/** The instance running in the caller's window or tab, if any (for `dash pane` reuse). */
export function instanceHere(
  instances: readonly Instance[],
  where: { group?: string; adapter?: string },
): Instance | undefined {
  if (where.group === undefined) return undefined;
  return instances.find((i) => i.group === where.group && i.adapter === where.adapter);
}
