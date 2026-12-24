import { useEffect, useState, type ReactNode } from 'react';
import type { Account, InvitationPreview } from '../shared/domain';
import { api, NetworkError, post } from './api';
import { Auth } from './Auth';
import { ErrorMessage } from './components';

const INVITE_PATH = /^\/invite\/([0-9a-f]{64})\/?$/;

/** The invitation token in the current URL, if the app was opened from an invitation link. */
export function invitationFromLocation() {
  return INVITE_PATH.exec(location.pathname)?.[1];
}

export const invitationLink = (token: string) => `${location.origin}/invite/${token}`;

const message = (error: unknown, fallback: string) =>
  error instanceof NetworkError
    ? 'Connect to the server to use this invitation.'
    : error instanceof Error
      ? error.message
      : fallback;

/**
 * Shown for `/invite/<token>`: what the invitation is for, then sign-in or registration (allowed
 * even while registration is closed), then joining the board.
 */
export function InvitationPage({
  token,
  user,
  onAuthenticated,
  onDone,
}: {
  token: string;
  user: Account | undefined;
  onAuthenticated: (user: Account) => void;
  /** Leaves the invitation, opening the joined board when there is one. */
  onDone: (boardId?: string) => void;
}) {
  const [preview, setPreview] = useState<InvitationPreview>();
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);
  useEffect(() => {
    let active = true;
    api<InvitationPreview>(`/invitations/${token}`)
      .then((value) => {
        if (active) setPreview(value);
      })
      .catch((error: unknown) => {
        if (active) setError(message(error, 'This invitation could not be opened.'));
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function join() {
    setJoining(true);
    setError('');
    try {
      const { boardId } = await api<{ boardId: string }>(`/invitations/${token}/accept`, post({}));
      onDone(boardId);
    } catch (error) {
      setError(message(error, 'Could not join the board.'));
      setJoining(false);
    }
  }

  if (!preview && !error)
    return (
      <div className="loading-screen">
        <span className="brand">▥ teamboard</span>
        <p>Opening your invitation…</p>
      </div>
    );
  if (!preview)
    return (
      <InvitationPanel title="Invitation unavailable">
        <ErrorMessage message={error} />
        <button className="primary full" onClick={() => onDone()}>
          Continue to teamboard
        </button>
      </InvitationPanel>
    );
  if (!user)
    return (
      <Auth
        invitation={{ token, ...preview }}
        onAuthenticated={(account) => {
          onAuthenticated(account);
          void join();
        }}
      />
    );
  const otherAccount = preview.email !== null && preview.email !== user.email;
  return (
    <InvitationPanel title={`Join “${preview.boardName}”`}>
      <p>
        {preview.invitedBy} invited you to this board. You are signed in as{' '}
        <strong>{user.email}</strong>.
      </p>
      {otherAccount && (
        <p className="muted">
          This invitation is for <strong>{preview.email}</strong>. Sign out in Settings, then open
          the link again and sign in with that account.
        </p>
      )}
      <ErrorMessage message={error} />
      <button
        className="primary full"
        disabled={joining || otherAccount}
        onClick={() => void join()}
      >
        {joining ? 'Joining…' : 'Join board'}
      </button>
      <button className="text-button" onClick={() => onDone()}>
        Not now
      </button>
    </InvitationPanel>
  );
}

function InvitationPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="auth-page">
      <section className="auth-panel">
        <div className="auth-form invitation-panel">
          <a className="brand" href="/">
            teamboard
          </a>
          <h1>{title}</h1>
          {children}
        </div>
      </section>
    </div>
  );
}
