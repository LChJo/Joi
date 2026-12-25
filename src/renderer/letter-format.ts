import type { LetterAddress, LetterRecipient, LetterSummary } from "../shared/letters";
import { addressId } from "./letter-client";
import { t } from "./i18n";

export function recipientName(to: LetterRecipient, addresses: LetterAddress[]) {
  return (
    addresses.find((a) => addressId(a) === addressId(to))?.name ??
    (to.kind === "joi" ? "Joi" : t("letters.unavailableGroup"))
  );
}
export const finished = (mail: LetterSummary) => mail.state === "replied" || mail.state === "failed";
export function statusLabel(mail: LetterSummary) {
  return t(`letters.${mail.state}` as const);
}
