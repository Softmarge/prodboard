import { NextRequest, NextResponse } from "next/server";
import { readToken, SESSION_COOKIE } from "./lib/auth";
import { readOpsToken, OPS_SESSION_COOKIE } from "./lib/ops/session";

// Protect the dashboard and the API (except auth endpoints). Uses jose only,
// which is Edge-compatible; no Prisma or bcrypt here.
const PUBLIC_API = ["/api/auth/login", "/api/auth/signup", "/api/auth/logout", "/api/auth/forgot", "/api/auth/reset", "/api/invite/", "/api/update-request/", "/api/health"];

// ProdBoard Ops is a separate surface with its own session cookie. Its auth
// endpoints and the login/setup pages are public; everything else needs a valid
// owner session. The tenant session never grants Ops access and vice versa.
const OPS_PUBLIC_API = ["/api/ops/auth/"];
const OPS_PUBLIC_PAGES = ["/ops/login", "/ops/setup/"];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // ---- ProdBoard Ops API ----
  if (pathname.startsWith("/api/ops")) {
    if (OPS_PUBLIC_API.some((p) => pathname.startsWith(p))) return NextResponse.next();
    const tok = req.cookies.get(OPS_SESSION_COOKIE)?.value;
    const owner = tok ? await readOpsToken(tok) : null;
    if (!owner) return NextResponse.json({ error: "Not signed in to Ops." }, { status: 401 });
    return NextResponse.next();
  }

  // ---- ProdBoard Ops pages ----
  if (pathname === "/ops" || pathname.startsWith("/ops/")) {
    if (OPS_PUBLIC_PAGES.some((p) => pathname === p || pathname.startsWith(p))) return NextResponse.next();
    const tok = req.cookies.get(OPS_SESSION_COOKIE)?.value;
    const owner = tok ? await readOpsToken(tok) : null;
    if (!owner) {
      const url = req.nextUrl.clone();
      url.pathname = "/ops/login";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  // ---- Tenant app ----
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const user = token ? await readToken(token) : null;

  const isApi = pathname.startsWith("/api");
  const isPublicApi = PUBLIC_API.some((p) => pathname.startsWith(p));

  if (isApi) {
    if (isPublicApi) return NextResponse.next();
    if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.next();
  }

  // Page routes
  if (pathname.startsWith("/dashboard")) {
    if (!user) {
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }
  }
  if ((pathname === "/login" || pathname === "/signup") && user) {
    const url = req.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*", "/login", "/signup", "/ops", "/ops/:path*", "/api/:path*"],
};
