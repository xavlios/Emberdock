/** Only same-site paths, so ?next= can't send people to another site after login. */
export const safeNext = (next: string | undefined) =>
  next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
