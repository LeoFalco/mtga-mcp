/**
 * Runs tasks one at a time. Sessions must not overlap: each one rotates the refresh
 * token, and a second attached session would look like the game being open.
 */
export function serialize(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    tail = run.catch(() => undefined);
    return run;
  };
}
