// Pure team-scope rules (no database), shared by lib/policy.ts and its tests.

export type WriteScope = { all: true } | { all: false; teamIds: Set<string> };

export type ScopeInput = {
  admin: boolean;
  memberTeamIds: string[]; // active memberships only
  ledTeamIds: string[];
  teams: { id: string; parentTeamId: string | null }[]; // every team in the organisation
};

/** The teams below `rootIds`, at any depth, plus the roots themselves. */
export function withDescendants(rootIds: string[], teams: { id: string; parentTeamId: string | null }[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const t of teams) {
    if (!t.parentTeamId) continue;
    const list = children.get(t.parentTeamId) || [];
    list.push(t.id);
    children.set(t.parentTeamId, list);
  }
  const out = new Set<string>();
  const stack = [...rootIds];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue; // also guards against a cycle in bad data
    out.add(id);
    for (const c of children.get(id) || []) stack.push(c);
  }
  return out;
}

export function buildScope(input: ScopeInput): WriteScope {
  if (input.admin) return { all: true };
  const ids = withDescendants(input.ledTeamIds, input.teams);
  for (const id of input.memberTeamIds) ids.add(id);
  return { all: false, teamIds: ids };
}

/** Is a piece of work owned by `teamId` inside this scope? Work with no team
 *  is admin-only, so nothing becomes editable by accident. */
export function inScope(scope: WriteScope, teamId: string | null | undefined): boolean {
  if (scope.all) return true;
  return !!teamId && scope.teamIds.has(teamId);
}
