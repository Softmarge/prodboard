// Which tasks and products a person may see, as pure rules (no database), so
// every endpoint that returns work applies the same ones.
//
// - Admins and viewers see the whole organization.
// - A manager sees the products they manage (product.pm matches their name) and
//   any task they own or review.
// - A task owner or reviewer sees only the tasks they own or review, plus those
//   tasks' products so names resolve.
// - A pending (unapproved) task is seen only by an admin, its owner and the
//   manager of its product.
export type Viewer = { uid: string; name: string; admin: boolean; viewAll: boolean; manages: boolean };
type P = { id: string; pm?: string | null };
type T = { id: string; productId?: string | null; ownerUserId?: string | null; reviewerUserId?: string | null; pending?: boolean };

const key = (s?: string | null) => (s || "").trim().toLowerCase();

export function visibleWork<PP extends P, TT extends T>(who: Viewer, allProducts: PP[], allTasks: TT[]): { products: PP[]; tasks: TT[] } {
  const mine = key(who.name);
  const own = (t: TT) => t.ownerUserId === who.uid || t.reviewerUserId === who.uid;
  let products = allProducts;
  let tasks = allTasks;
  if (!who.viewAll) {
    const managed = new Set(who.manages ? allProducts.filter((p) => key(p.pm) === mine).map((p) => p.id) : []);
    tasks = allTasks.filter((t) => (!!t.productId && managed.has(t.productId)) || own(t));
    const involved = new Set(allTasks.filter((t) => own(t) && t.productId).map((t) => t.productId as string));
    products = allProducts.filter((p) => managed.has(p.id) || involved.has(p.id));
  }
  const pmOf = new Map(allProducts.map((p) => [p.id, key(p.pm)]));
  tasks = tasks.filter((t) => {
    if (!t.pending || who.admin || t.ownerUserId === who.uid) return true;
    const pm = t.productId ? pmOf.get(t.productId) : undefined;
    return pm !== undefined && pm === mine;
  });
  return { products, tasks };
}
