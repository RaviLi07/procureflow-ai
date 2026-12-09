import * as React from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSessionUser } from "@/server/auth/guard";
import { SESSION_COOKIE_NAME } from "@/server/auth/session";
import { PortalShellClient } from "@/components/layout/PortalShellClient";

export const dynamic = "force-dynamic";

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const user = await getServerSessionUser(token);

  if (!user) {
    redirect("/login");
  }

  return <PortalShellClient initialUser={user}>{children}</PortalShellClient>;
}
