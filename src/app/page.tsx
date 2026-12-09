import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSessionUser } from "@/server/auth/guard";
import { SESSION_COOKIE_NAME } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function RootPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const user = await getServerSessionUser(token);

  if (!user) {
    redirect("/login");
  }

  redirect(user.isSuperAdmin ? "/platform" : "/dashboard");
}
