jest.mock('@prisma/client', () => ({ FileVisibility: { PUBLIC: 'PUBLIC', PRIVATE: 'PRIVATE' } }));

import { updateUserWithProfilePhoto } from '../profilePhotoPersistence.service';

const txWithPhoto = (photo: any) => ({
  file: {
    findUnique: jest.fn().mockResolvedValue(photo),
    update: jest.fn().mockResolvedValue({ ...photo, visibility: 'PUBLIC' })
  },
  user: { update: jest.fn().mockResolvedValue({ id: 'synthetic-user' }) }
});

describe('profile photo persistence', () => {
  test('atomically promotes the owner’s private image and binds only its canonical content URL', async () => {
    const tx = txWithPhoto({ id: 'synthetic-image', ownerId: 'synthetic-user', mimeType: 'image/png', visibility: 'PRIVATE' });
    await updateUserWithProfilePhoto(tx, 'synthetic-user', {
      avatar: 'https://attacker.invalid/kyc/private-document',
      profilePhotoFileId: 'synthetic-image'
    }, true);
    expect(tx.file.update).toHaveBeenCalledWith({ where: { id: 'synthetic-image' }, data: { visibility: 'PUBLIC' } });
    expect(tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'synthetic-user' },
      data: expect.objectContaining({ avatar: '/api/files/content/synthetic-image', profilePhotoFileId: 'synthetic-image' })
    }));
  });

  test('does not expose another owner’s private image or any non-image/KYC reference', async () => {
    const privateOther = txWithPhoto({ id: 'other-private', ownerId: 'other-user', mimeType: 'image/png', visibility: 'PRIVATE' });
    await expect(updateUserWithProfilePhoto(privateOther, 'synthetic-user', { profilePhotoFileId: 'other-private' }, true))
      .rejects.toMatchObject({ status: 403, code: 'PROFILE_PHOTO_FORBIDDEN' });
    expect(privateOther.user.update).not.toHaveBeenCalled();
    expect(privateOther.file.update).not.toHaveBeenCalled();

    const nonImage = txWithPhoto({ id: 'synthetic-document', ownerId: 'synthetic-user', mimeType: 'application/pdf', visibility: 'PRIVATE' });
    await expect(updateUserWithProfilePhoto(nonImage, 'synthetic-user', { profilePhotoFileId: 'synthetic-document' }, true))
      .rejects.toMatchObject({ status: 400, code: 'PROFILE_PHOTO_NOT_IMAGE' });
    expect(nonImage.user.update).not.toHaveBeenCalled();

    const missingKycDocument = txWithPhoto(null);
    await expect(updateUserWithProfilePhoto(missingKycDocument, 'synthetic-user', { profilePhotoFileId: 'kyc-private-id' }, true))
      .rejects.toMatchObject({ status: 404, code: 'PROFILE_PHOTO_NOT_FOUND' });
    expect(missingKycDocument.user.update).not.toHaveBeenCalled();
  });

  test('permits an already public image and clears both fields together', async () => {
    const publicImage = txWithPhoto({ id: 'public-image', ownerId: 'another-user', mimeType: 'image/jpeg', visibility: 'PUBLIC' });
    await updateUserWithProfilePhoto(publicImage, 'synthetic-user', { profilePhotoFileId: 'public-image' }, true);
    expect(publicImage.file.update).not.toHaveBeenCalled();
    expect(publicImage.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ avatar: '/api/files/content/public-image' })
    }));

    const cleared = txWithPhoto(null);
    await updateUserWithProfilePhoto(cleared, 'synthetic-user', { avatar: 'old', profilePhotoFileId: null }, true);
    expect(cleared.file.findUnique).not.toHaveBeenCalled();
    expect(cleared.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ avatar: null, profilePhotoFileId: null })
    }));
  });
});
