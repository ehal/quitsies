// invitations.ts — typed wrappers for the consented trip-invite flow (MEMBER-02).
//
// Real routes (backend/apps/trips/urls.py, verified):
//   GET    /api/trips/:id/invitations/       -> Invitation[]            (pending only; member-scoped)
//   POST   /api/trips/:id/invitations/       {person?}  -> 201 InvitationCreated (token, ONCE)
//   DELETE /api/trips/:id/invitations/:pk/   {reason}   -> 204          (audited soft-delete)
//   POST   /api/invitations/preview/         {token}    -> InvitationPreview   (UNAUTHENTICATED)
//   POST   /api/invitations/accept/          {token}    -> Trip                (authenticated)
//
// WHY PREVIEW IS A POST FOR WHAT IS OBVIOUSLY A READ: the token is a bearer credential. As a url
// path segment it would be written verbatim into the gunicorn access log and the nginx/Caddy logs
// on every single click — a live credential sitting in plaintext on disk for the whole retention
// window. In a request body it is not logged. The shareable link `/invite/<token>` is therefore a
// FRONTEND route: the SPA reads the token out of its own address bar and posts it here.
//
// Every response is zod-parsed at the boundary ("don't trust the wire", T-05-09).

import { api } from "./client";
import { Invitation, InvitationCreated, InvitationPreview, Trip } from "./dto";
import type { InvitationCreatedT, InvitationPreviewT, InvitationT, TripT } from "./dto";
import { z } from "zod";

const InvitationList = z.array(Invitation);

/** GET /api/trips/:id/invitations/ — pending invites (accepted + revoked are excluded server-side). */
export async function listInvitations(tripId: number): Promise<InvitationT[]> {
  const res = await api.get(`/trips/${tripId}/invitations/`);
  return InvitationList.parse(res.data);
}

/**
 * POST /api/trips/:id/invitations/ — mint a single-use link, optionally bound to a participant.
 *
 * Binding it is what makes the invitee's personal balance render the moment they accept (the
 * server links that Person to their account), so the UI always passes one.
 * The returned `token` is unrecoverable afterwards — show or copy it now or mint a new invite.
 */
export async function createInvitation(
  tripId: number,
  person: number | null,
): Promise<InvitationCreatedT> {
  const res = await api.post(`/trips/${tripId}/invitations/`, { person });
  return InvitationCreated.parse(res.data);
}

/**
 * DELETE /api/trips/:id/invitations/:pk/ — revoke. A reason is REQUIRED (a blank one is a 400
 * REASON_REQUIRED), because revocation is the project's audited soft-delete, not a row removal.
 * Body-on-DELETE mirrors deleteExpense.
 */
export async function revokeInvitation(
  tripId: number,
  invitationId: number,
  reason: string,
): Promise<void> {
  await api.delete(`/trips/${tripId}/invitations/${invitationId}/`, { data: { reason } });
}

/**
 * POST /api/invitations/preview/ — what a logged-out link-holder is shown before registering.
 *
 * The only unauthenticated call in the SPA. Every failure mode (unknown / revoked / expired /
 * already used) comes back as the SAME 400 INVITATION_INVALID, deliberately, so the endpoint
 * cannot be used to probe which trips or links exist — the UI must therefore render one honest
 * "this link no longer works" state rather than trying to explain which of the four it was.
 */
export async function previewInvitation(token: string): Promise<InvitationPreviewT> {
  const res = await api.post("/invitations/preview/", { token });
  return InvitationPreview.parse(res.data);
}

/** POST /api/invitations/accept/ — join the trip. Returns the trip you just joined. */
export async function acceptInvitation(token: string): Promise<TripT> {
  const res = await api.post("/invitations/accept/", { token });
  return Trip.parse(res.data);
}
