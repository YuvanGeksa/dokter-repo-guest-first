import Link from "next/link";
import { AlertCircle, ArrowRight, ShieldCheck } from "lucide-react";

export const dynamic = "force-dynamic";

export default function SetupPage() {
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <section className="glass-panel w-full max-w-xl rounded-[30px] p-6 sm:p-8">
        <div className="mb-5 grid size-12 place-items-center rounded-2xl border border-amber-200/15 bg-amber-100/[.06] text-amber-100">
          <AlertCircle size={22} />
        </div>
        <p className="eyebrow">WORKSPACE SETUP</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Guest workspace belum tersedia.</h1>
        <p className="mt-3 text-sm leading-6 muted">
          Dokter Repo sekarang tidak memakai login email/password. Aplikasi membuat user guest secara otomatis melalui Supabase Auth.
          Aktifkan fitur anonymous sign-ins agar workspace dapat dibuat.
        </p>
        <div className="mt-6 rounded-2xl border border-white/[.08] bg-black/20 p-4">
          <div className="flex items-center gap-2 text-sm font-medium"><ShieldCheck size={16} className="text-emerald-200" /> Supabase Dashboard</div>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-xs leading-5 muted">
            <li>Buka Authentication → Sign In / Providers (atau konfigurasi Auth).</li>
            <li>Aktifkan <strong className="text-white/80">Allow anonymous sign-ins</strong>.</li>
            <li>Pastikan `NEXT_PUBLIC_SUPABASE_URL` dan `NEXT_PUBLIC_SUPABASE_ANON_KEY` sudah diatur di deployment.</li>
            <li>Deploy ulang, lalu buka workspace lagi.</li>
          </ol>
        </div>
        <Link href="/dashboard" className="primary-button mt-6 w-full">Coba lagi <ArrowRight size={15} /></Link>
        <p className="mt-4 text-center text-[10px] muted">Tidak perlu membuat akun email atau password.</p>
      </section>
    </main>
  );
}
