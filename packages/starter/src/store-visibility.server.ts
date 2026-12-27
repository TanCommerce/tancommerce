import { resolveSession } from "@tanstack/cms-core/server";
import { evaluateStoreVisibility } from "tancommerce";

export async function starterVisibility(request: Request) {
  await import("./cms.server.ts");
  return evaluateStoreVisibility({
    target: "commerce",
    async authorizePreview() {
      const session = await resolveSession(request, { fresh: true });
      return (
        session.isAuthenticated &&
        !session.agent &&
        !session.scope?.apiKeyId &&
        !session.scope?.collections &&
        Boolean(session.user?.id) &&
        (session.isAdmin || session.permissions.includes("content.write"))
      );
    },
  });
}
