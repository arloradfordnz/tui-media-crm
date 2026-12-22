// Which delivery files a client may see or act on. 'uploading' has no file
// behind it yet, and 'not_sent' is a draft: uploaded for Arlo to review, and
// out of the portal until he sends it. Everything a client reaches (portal,
// its actions, share links, reminders, retainer counts) goes through here.
export const HIDDEN_FROM_CLIENT = ['uploading', 'not_sent']

export function isClientVisible(deliveryStatus: string | null | undefined) {
  return !HIDDEN_FROM_CLIENT.includes(deliveryStatus ?? '')
}
