import type { ConnectorAuth } from "./connectorStore";
import { gmailData } from "./gmailProvider";

export const GMAIL_SCOPES =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly";

export async function getGmailData(auth: ConnectorAuth) {
  return gmailData(auth);
}
