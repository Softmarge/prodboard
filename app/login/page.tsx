"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import PasswordInput from "@/app/components/PasswordInput";
import BrandLogo from "@/app/components/BrandLogo";
import { buildQuery, parseQuery } from "@/app/components/links";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error || "Sign in failed.");
        setBusy(false);
        return;
      }
      // Someone who opened a view link while signed out goes on to that view. Only
      // known view settings are kept, and the destination is always the dashboard.
      router.push(`/dashboard${buildQuery(parseQuery(window.location.search))}`);
      router.refresh();
    } catch {
      setErr("Network error. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="authwrap">
      <div className="authcard">
        <div className="brandrow">
          <Link href="/" className="logo" style={{ textDecoration: "none", color: "inherit" }} aria-label="ProdBoard home">
            <BrandLogo height={30} sub="Tech delivery visibility" />
          </Link>
        </div>
        <h1>Sign in</h1>
        <p className="lead">Welcome back. Enter your details to continue.</p>
        <form onSubmit={submit}>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <PasswordInput id="password" autoComplete="current-password" value={password} onChange={setPassword} />
            <div style={{ marginTop: 6, textAlign: "right" }}>
              <Link href="/forgot" className="hint" style={{ color: "var(--accent)" }}>Forgot password?</Link>
            </div>
          </div>
          {err && <div className="err" role="alert">{err}</div>}
          <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%", marginTop: 6 }}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <div className="foot">
          {process.env.NEXT_PUBLIC_SIGNUP_OPEN === "true"
            ? <>New here? <Link href="/signup">Create an account</Link></>
            : <>New here? ProdBoard is invite-only. Open the invite link your admin sent you to create your account.</>}
        </div>
      </div>
    </div>
  );
}
