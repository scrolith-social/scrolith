import { FileVisibility } from '@prisma/client';

export class ProfilePhotoPersistenceError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'ProfilePhotoPersistenceError';
  }
}

/** Validate/authorize the image and update its visibility and User reference atomically. */
export const updateUserWithProfilePhoto = async (tx: any, userId: string, data: Record<string, unknown>, hasPhotoChange: boolean) => {
  const updateData = { ...data };
  if (hasPhotoChange) {
    const photoId = String(updateData.profilePhotoFileId || '').trim();
    if (photoId && !photoId.toLowerCase().startsWith('disk:')) {
      const photo = await tx.file.findUnique({
        where: { id: photoId },
        select: { id: true, ownerId: true, mimeType: true, visibility: true }
      });
      if (!photo) throw new ProfilePhotoPersistenceError('Profile photo was not found', 404, 'PROFILE_PHOTO_NOT_FOUND');
      if (!String(photo.mimeType || '').toLowerCase().startsWith('image/')) {
        throw new ProfilePhotoPersistenceError('Profile photo must be an image', 400, 'PROFILE_PHOTO_NOT_IMAGE');
      }
      if (photo.ownerId !== userId && photo.visibility !== FileVisibility.PUBLIC) {
        throw new ProfilePhotoPersistenceError('Profile photo is not available to this account', 403, 'PROFILE_PHOTO_FORBIDDEN');
      }
      if (photo.ownerId === userId && photo.visibility !== FileVisibility.PUBLIC) {
        await tx.file.update({ where: { id: photo.id }, data: { visibility: FileVisibility.PUBLIC } });
      }
      // Ignore any caller-supplied avatar URL when a File id is being bound.
      updateData.avatar = `/api/files/content/${encodeURIComponent(photo.id)}`;
    } else {
      // Preserve the legacy disk: media contract while ensuring a cleared id clears its URL.
      updateData.avatar = photoId || null;
    }
  }
  return tx.user.update({ where: { id: userId }, data: updateData });
};
