// Errors from the server can carry a code (BRD 5.8), for example TS-001. People see "TS-001: A day cannot have more than 24 hours."
// so they can quote the code to HR. The server also sends `reason` (the specific detail, such as "this day already has 24"),
// which is added when it says something the managed message does not.
type CodedError = { error?: string; errorCode?: string; reason?: string };

const plain = (text: string) => text.replace(/[.\s]+$/, '').toLowerCase();

export function codedMessage(data: CodedError | null | undefined): string | undefined {
  if (!data?.error) return data?.error;
  if (!data.errorCode) return data.error;
  let text = data.error;
  if (data.reason && plain(data.reason) !== plain(data.error)) {
    // The reason already contains the message (with more detail): show the reason alone.
    text = plain(data.reason).includes(plain(data.error)) ? data.reason : `${data.error} (${data.reason})`;
  }
  return text.startsWith(`${data.errorCode}:`) ? text : `${data.errorCode}: ${text}`;
}
