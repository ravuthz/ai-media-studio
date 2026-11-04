import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Spinner } from "./components/ui";
import { useJobEvents } from "./lib/events";
import { meQuery, useMe } from "./lib/queries";
import { AuthPage } from "./routes/auth";
import { ProjectsPage } from "./routes/projects";

// The editor is the heavy part of the app: load it only when opened.
const EditorPage = lazy(() => import("./routes/editor").then((m) => ({ default: m.EditorPage })));

interface Ctx {
  queryClient: QueryClient;
}

function Root() {
  const { data: user } = useMe();
  useJobEvents(Boolean(user));
  return <Outlet />;
}

const rootRoute = createRootRouteWithContext<Ctx>()({ component: Root });

const requireUser = async ({ context }: { context: Ctx }) => {
  const user = await context.queryClient.ensureQueryData(meQuery);
  if (!user) throw redirect({ to: "/login" });
};

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: requireUser,
  component: ProjectsPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: () => <AuthPage mode="login" />,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/register",
  component: () => <AuthPage mode="register" />,
});

export const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId",
  beforeLoad: requireUser,
  component: () => (
    <Suspense
      fallback={
        <div className="grid h-full place-items-center text-muted">
          <Spinner />
        </div>
      }
    >
      <EditorPage />
    </Suspense>
  ),
});

const routeTree = rootRoute.addChildren([indexRoute, loginRoute, registerRoute, editorRoute]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent" });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
