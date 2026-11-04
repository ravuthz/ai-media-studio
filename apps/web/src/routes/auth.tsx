import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Button, Field, Input } from "../components/ui";
import { ApiError, api } from "../lib/api";
import { qk } from "../lib/queries";
import type { User } from "../lib/types";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");

  const submit = useMutation({
    mutationFn: () =>
      api<{ user: User }>(`/auth/${mode}`, {
        json: mode === "register" ? { email, password, name } : { email, password },
      }),
    onSuccess: ({ user }) => {
      qc.setQueryData(qk.me, user);
      void navigate({ to: "/" });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit.mutate();
  };

  const error = submit.error instanceof ApiError ? submit.error : null;
  const fieldError = (field: string) =>
    (error?.details as { path: string; message: string }[] | undefined)?.find(
      (d) => d.path === field,
    )?.message;

  return (
    <main className="grid h-full place-items-center p-4">
      <form
        onSubmit={onSubmit}
        className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-line bg-panel p-6"
      >
        <div>
          <h1 className="text-lg font-semibold">AI Media Studio</h1>
          <p className="text-sm text-muted">
            {mode === "login" ? "Sign in to your workspace" : "Create your account"}
          </p>
        </div>
        {mode === "register" && (
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </Field>
        )}
        <Field label="Email" hint={fieldError("email")}>
          <Input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
          />
        </Field>
        <Field
          label="Password"
          hint={
            fieldError("password") ?? (mode === "register" ? "At least 8 characters" : undefined)
          }
        >
          <Input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </Field>
        {error && !error.details && <p className="text-sm text-bad">{error.message}</p>}
        <Button variant="primary" type="submit" disabled={submit.isPending}>
          {mode === "login" ? "Sign in" : "Create account"}
        </Button>
        <p className="text-center text-sm text-muted">
          {mode === "login" ? (
            <>
              No account?{" "}
              <Link to="/register" className="text-accent">
                Register
              </Link>
            </>
          ) : (
            <>
              Have an account?{" "}
              <Link to="/login" className="text-accent">
                Sign in
              </Link>
            </>
          )}
        </p>
      </form>
    </main>
  );
}
