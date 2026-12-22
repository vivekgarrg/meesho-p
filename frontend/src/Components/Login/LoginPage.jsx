import React, { useState } from "react";
import { Alert, Button, Card, Field, Input, Stack } from "../../ui";
import { useNavigate } from "react-router-dom";
import PublicShell, { OFFER, useGoToSignup } from "../Landing/PublicShell";
import { useAuth } from "../../contexts/AuthContext";

export default function LoginPage() {
  const { login } = useAuth();
  const goToSignup = useGoToSignup();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await login(username, password);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err.message || "Login failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicShell>
      <div className="pub-login">
        <h1>Sign in to Rudam</h1>
        <Card>
          <form onSubmit={handleSubmit}>
            <Stack gap={16}>
              <Field label="Username"><Input size="lg" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus required /></Field>
              <Field label="Password"><Input size="lg" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></Field>
              {error && <Alert tone="bad">{error}</Alert>}
              <Button type="submit" variant="primary" size="lg" block loading={submitting}>Sign in</Button>
            </Stack>
          </form>
        </Card>
        <p>No account yet? <a href="/#signup" onClick={goToSignup}>Get your free year</a><br />{OFFER}.</p>
      </div>
    </PublicShell>
  );
}
