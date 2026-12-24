import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getJwtSigningSecretBytes } from "@/lib/env-secrets";

const COOKIE_NAME = process.env.COOKIE_NAME || "auth_session";
const SUPER_ADMIN_COOKIE_NAME = "super_admin_session";

/** `CORS_ALLOWED_ORIGINS` is a list such as "https://a.example,https://b.example". */
function isAllowedOrigin(origin: string): boolean {
  if (
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  ) {
    return true;
  }
  return (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((allowed) => allowed.trim())
    .includes(origin);
}

export default async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // The installed phone app needs no permission to call the API. A browser on another
  // address does, and only gets it when that address is listed.
  if (pathname.startsWith("/api/mobile") || pathname === "/api/upload") {
    const origin = request.headers.get("origin");
    if (!origin || !isAllowedOrigin(origin)) {
      return request.method === "OPTIONS"
        ? new NextResponse(null, { status: 204 })
        : NextResponse.next();
    }
    const corsHeaders: Record<string, string> = {
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, Authorization, X-Client-Mutation-Id",
    };
    if (request.method === "OPTIONS") {
      return new NextResponse(null, { status: 204, headers: corsHeaders });
    }
    const res = NextResponse.next();
    for (const [k, v] of Object.entries(corsHeaders)) {
      res.headers.set(k, v);
    }
    return res;
  }

  // Ignore static assets, next internal files, and other APIs
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api") ||
    pathname === "/favicon.ico" ||
    pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  // Dedicated Super Admin portal routing (completely isolated from tenant sessions)
  if (pathname === "/super-admin/login" || pathname.startsWith("/super-admin")) {
    const superToken = request.cookies.get(SUPER_ADMIN_COOKIE_NAME)?.value;
    let superSession: { superAdminId: string; scope: string } | null = null;

    if (superToken) {
      try {
        const { payload } = await jwtVerify(
          superToken,
          getJwtSigningSecretBytes(),
        );
        if (
          payload?.scope === "super_admin" &&
          typeof payload?.superAdminId === "string"
        ) {
          superSession = {
            superAdminId: payload.superAdminId,
            scope: payload.scope,
          };
        }
      } catch {
        superSession = null;
      }
    }

    if (pathname === "/super-admin/login") {
      // The page checks the session record. Redirecting on the token alone would
      // loop when the session was revoked.
      return NextResponse.next();
    }

    if (!superSession) {
      return NextResponse.redirect(new URL("/super-admin/login", request.url));
    }

    return NextResponse.next();
  }

  const isPublicRoute =
    pathname.startsWith("/auth") ||
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up");
  // For everyone, signed in or not. The app stores ask for the first one.
  if (["/privacy", "/terms", "/contact"].includes(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get(COOKIE_NAME)?.value;

  let session: {
    userId: string;
    tenantId?: string;
    username: string;
    role: "admin" | "member";
  } | null = null;

  if (token) {
    try {
      const { payload } = await jwtVerify(token, getJwtSigningSecretBytes());
      if (
        payload?.scope === undefined &&
        payload?.purpose === undefined &&
        typeof payload?.userId === "string"
      ) {
        session = payload as unknown as {
          userId: string;
          tenantId?: string;
          username: string;
          role: "admin" | "member";
        };
      }
    } catch {
      session = null;
    }
  }

  // Redirect unauthenticated users to sign-in page if accessing protected routes
  if (!session && !isPublicRoute) {
    const signInUrl = new URL("/auth/sign-in", request.url);
    return NextResponse.redirect(signInUrl);
  }

  // Clear stale cookie when redirected from a server layout/page due to missing DB session
  if (isPublicRoute && request.nextUrl.searchParams.get("session") === "expired") {
    const res = NextResponse.next();
    if (token) {
      res.cookies.delete(COOKIE_NAME);
    }
    return res;
  }

  // Redirect authenticated users away from public auth pages
  if (session && isPublicRoute) {
    const homeUrl = new URL("/", request.url);
    return NextResponse.redirect(homeUrl);
  }

  // Protect admin routes
  if (pathname.startsWith("/admin") && session?.role !== "admin") {
    const homeUrl = new URL("/", request.url);
    return NextResponse.redirect(homeUrl);
  }

  return NextResponse.next();
}

export const config = {
  // matcher: [
  //   "/((?!api|_next/static|_next/image|favicon.ico|.*\\.js|.*\\.css).*)",
  // ],
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
