import { checkFile, mimeOf, photoName, sha256Hex } from './upload'

describe('M18 upload helpers', () => {
  it('works out the file type, also when the browser leaves it empty (HEIC)', () => {
    expect(mimeOf({ name: 'a.pdf', type: 'application/pdf' })).toBe('application/pdf')
    expect(mimeOf({ name: 'IMG_0001.HEIC', type: '' })).toBe('image/heic')
    expect(mimeOf({ name: 'photo.heif', type: 'image/heif' })).toBe('image/heic')
    expect(mimeOf({ name: 'scan.JPG', type: '' })).toBe('image/jpeg')
    expect(mimeOf({ name: 'notes.docx', type: 'application/msword' })).toBeNull()
  })

  it('checks type and size like the storage bucket', () => {
    expect(checkFile({ name: 'a.png', type: 'image/png', size: 10 })).toBeNull()
    expect(checkFile({ name: 'a.zip', type: 'application/zip', size: 10 })).toBe('type')
    expect(checkFile({ name: 'a.pdf', type: 'application/pdf', size: 0 })).toBe('empty')
    expect(checkFile({ name: 'a.pdf', type: 'application/pdf', size: 21 * 1024 * 1024 })).toBe(
      'size',
    )
  })

  it('hashes the file content (SHA-256, the same as the folder agent)', async () => {
    const blob = new Blob(['abc'])
    expect(await sha256Hex(blob)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('names photos taken in the app', () => {
    expect(photoName('jpeg', new Date(2026, 11, 3, 14, 5, 2))).toBe('bill-20261203-140502.jpg')
    expect(photoName('png', new Date(2026, 0, 1, 0, 0, 0))).toBe('bill-20260101-000000.png')
  })
})
