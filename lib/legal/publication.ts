/**
 * Public legal pages stay in draft until applicable legal requirements are
 * reviewed, the written commitments are operationally supported, the owner
 * approves an effective date, and the owner authorizes publication.
 * Registration must not store acceptance of that draft as acceptance of a
 * finalized Terms or Privacy Policy.
 *
 * Change `status` to "published" only in a later change that also removes the
 * draft banner and supplies versions that do not contain "draft".
 */
export type LegalPublicationState =
  | { readonly status: "draft" }
  | {
      readonly status: "published";
      readonly termsVersion: string;
      readonly privacyVersion: string;
    };

export const CURRENT_LEGAL_PUBLICATION = {
  status: "draft",
} as const satisfies LegalPublicationState;

export type RegistrationAcceptanceUi =
  | { required: false }
  | { required: true; termsVersion: string; privacyVersion: string };

export function registrationAcceptanceUi(
  publication: LegalPublicationState = CURRENT_LEGAL_PUBLICATION,
): RegistrationAcceptanceUi {
  if (publication.status !== "published") return { required: false };
  return {
    required: true,
    termsVersion: publication.termsVersion,
    privacyVersion: publication.privacyVersion,
  };
}
