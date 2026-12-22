import React, { useState } from "react";
import { Alert, Button, Field, Input, Modal, Stack } from "../ui";
import { useAuth } from "../contexts/AuthContext";

export function ChangePasswordModal({ onClose }) {
  const { changePassword } = useAuth();
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (newPassword.length < 4) return setError("New password must be at least 4 characters.");
    if (newPassword !== again) return setError("New password and confirmation do not match.");
    setSubmitting(true);
    try {
      await changePassword(oldPassword, newPassword);
      setSuccess(true);
    } catch (err) {
      setError(err.message || "Could not change password.");
    } finally {
      setSubmitting(false);
    }
    return undefined;
  };

  return (
    <Modal title="Change password" size="sm" onClose={onClose} busy={submitting}
      footer={success ? <Button variant="primary" onClick={onClose}>Done</Button> : (
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="change-password" variant="primary" loading={submitting}>Update password</Button>
        </>
      )}>
      {success ? <Alert tone="good">Password updated.</Alert> : (
        <Stack as="form" id="change-password" gap={14} onSubmit={handleSubmit}>
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} autoFocus required /></Field>
          <Field label="New password" hint="At least 4 characters"><Input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required /></Field>
          <Field label="New password again"><Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></Field>
          {error && <Alert tone="bad" compact>{error}</Alert>}
        </Stack>
      )}
    </Modal>
  );
}
