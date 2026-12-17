/** What `group` was asked for: its name, what goes in it, and its flags. */
export interface GroupArgs {
  label: string | undefined;
  members: string[];
  id: string | undefined;
  rolled: boolean;
}

export function groupArgs(args: readonly string[]): GroupArgs {
  const rolled = args.includes('--rolled');
  const at = args.indexOf('--id');
  const id = at === -1 ? undefined : args[at + 1];
  // Without `--id`, `at` is -1 and `at + 1` is 0: unguarded, the name itself
  // would be dropped and the first member taken for it.
  const words = args.filter(
    (word, index) => word !== '--rolled' && (at === -1 || (index !== at && index !== at + 1)),
  );
  const [label, ...members] = words;
  return { label, members, id, rolled };
}
