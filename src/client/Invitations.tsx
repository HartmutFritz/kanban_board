import { useEffect, useState, type FormEvent } from 'react';
import type { CreatedInvitation, InvitationSummary } from '../shared/domain';
import { api, NetworkError, post } from './api';
import { ErrorMessage } from './components';
import { invitationLink } from './Invitation';

const date = (value: string) =>
  new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/**
 * The owner's invitation links: create one (optionally for a single email address), copy it,
 * and revoke pending ones. A link is shown only right after it is created.
 */
export function Invitations({ boardId }: { boardId: string }) {
  const [pending, setPending] = useState<InvitationSummary[]>([]);
  const [created, setCreated] = useState<CreatedInvitation>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const failed = (error: unknown, fallback: string) =>
    setError(
      error instanceof NetworkError
        ? 'Connect to the server to manage invitations.'
        : error instanceof Error
          ? error.message
          : fallback,
    );
  useEffect(() => {
    let active = true;
    api<InvitationSummary[]>(`/boards/${boardId}/invitations`)
      .then((list) => {
        if (active) setPending(list);
      })
      .catch((error: unknown) => {
        if (active) failed(error, 'Could not load invitations.');
      });
    return () => {
      active = false;
    };
  }, [boardId]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const email = String(new FormData(formElement).get('inviteEmail') ?? '').trim();
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const invitation = await api<CreatedInvitation>(
        `/boards/${boardId}/invitations`,
        post(email ? { email } : {}),
      );
      setCreated(invitation);
      setPending((list) => [...list, invitation]);
      formElement.reset();
    } catch (error) {
      failed(error, 'Could not create the invitation.');
    } finally {
      setBusy(false);
    }
  }
  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setError('Copying is not available here. Select the link and copy it.');
    }
  }
  async function revoke(id: string) {
    setError('');
    try {
      await api(`/boards/${boardId}/invitations/${id}`, { method: 'DELETE' });
      setPending((list) => list.filter((invitation) => invitation.id !== id));
      if (created?.id === id) setCreated(undefined);
    } catch (error) {
      failed(error, 'Could not revoke the invitation.');
    }
  }

  return (
    <section className="invitations" aria-label="Invitations">
      <h3 className="dialog-section-title">Invite by link</h3>
      <p className="muted">
        A link adds one person to this board within 7 days, including people without an account,
        even when registration is closed. Limit it to an email address so it is useless to anyone
        else.
      </p>
      <form className="invite-form" onSubmit={(event) => void create(event)}>
        <label>
          Only for this email (optional)
          <input type="email" name="inviteEmail" placeholder="anyone with the link" />
        </label>
        <button className="secondary" disabled={busy}>
          Create invite link
        </button>
      </form>
      {created && (
        <div className="invite-link" role="status">
          <input
            readOnly
            aria-label="Invite link"
            value={invitationLink(created.token)}
            onFocus={(event) => event.currentTarget.select()}
          />
          <button className="primary" onClick={() => void copy(invitationLink(created.token))}>
            {copied ? 'Copied' : 'Copy link'}
          </button>
          <small className="muted">
            Send this link yourself. It is shown only now; create a new one if it gets lost.
          </small>
        </div>
      )}
      {pending.length > 0 && (
        <ul className="invitation-list" aria-label="Open invitations">
          {pending.map((invitation) => (
            <li key={invitation.id}>
              <span>
                <strong>{invitation.email ?? 'Anyone with the link'}</strong>
                <small>
                  Expires {date(invitation.expiresAt)} · created by {invitation.invitedBy}
                </small>
              </span>
              <button
                className="text-button danger"
                aria-label={`Revoke invitation for ${invitation.email ?? 'anyone with the link'}`}
                onClick={() => void revoke(invitation.id)}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorMessage message={error} />
    </section>
  );
}
