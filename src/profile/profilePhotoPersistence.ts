export type PersistedProfilePhoto = {
  avatar?: string | null;
  profilePhotoFileId?: string | null;
  profile_photo_file_id?: string | null;
};

/** Require an explicit server confirmation before replacing the current avatar. */
export const requirePersistedProfilePhoto = (
  saved: PersistedProfilePhoto,
  expectedFileId: string
): { avatar: string; profilePhotoFileId: string } => {
  const profilePhotoFileId = String(saved.profilePhotoFileId || saved.profile_photo_file_id || '').trim();
  const avatar = String(saved.avatar || '').trim();
  if (!expectedFileId || profilePhotoFileId !== expectedFileId || !avatar) {
    throw new Error('The server did not confirm the saved profile photo.');
  }
  return { avatar, profilePhotoFileId };
};

/** Apply avatar state only after the backend confirms the persisted assignment. */
export const saveProfilePhotoBeforeApplying = async <T extends PersistedProfilePhoto>(
  persist: () => Promise<T>,
  applyPersisted: (saved: T) => void
): Promise<T> => {
  const saved = await persist();
  applyPersisted(saved);
  return saved;
};
