import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

/**
 * Every visitor receives a server-verifiable Supabase anonymous user.
 * This keeps all existing user_id ownership checks while removing the
 * email/password sign-in wall from the product.
 */
export async function middleware(req: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) {
    return NextResponse.redirect(new URL("/setup?reason=supabase", req.url));
  }

  let response = NextResponse.next({ request: req });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list: { name: string; value: string; options: import("@supabase/ssr").CookieOptions }[]) => {
        list.forEach(({ name, value }) => req.cookies.set(name, value));
        response = NextResponse.next({ request: req });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      const { data, error } = await supabase.auth.signInAnonymously({
        options: { data: { workspace_type: "guest" } },
      });

      if (error || !data.session) {
        const setup = NextResponse.redirect(new URL("/setup?reason=anonymous", req.url));
        response.cookies.getAll().forEach((cookie) => setup.cookies.set(cookie));
        return setup;
      }
    }
  } catch {
    return NextResponse.redirect(new URL("/setup?reason=unavailable", req.url));
  }

  return response;
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/agent/:path*",
    "/repositories/:path*",
    "/activity/:path*",
    "/settings/:path*",
    "/api/:path*",
  ],
};
