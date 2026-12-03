export const MAX_RESUME_BYTES = 10 * 1024 * 1024;
export const MAX_RESUME_CHARS = 20000;
export const MAX_RESUME_PAGES = 6;
export const RESUME_ACCEPT = '.pdf,.doc,.docx,.txt,.md,.png,.jpg,.jpeg,.webp';

export function resumeExtension(name) {
  const extension = typeof name === 'string' ? name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] : '';
  if (!RESUME_ACCEPT.split(',').includes(extension)) throw new Error('请上传 PDF、DOC / DOCX、JPG / JPEG / PNG 图片或文字文件。暂不支持 WPS、Pages、PPT 和压缩包。');
  return extension;
}

export function validateResumeFile(file) {
  const extension = resumeExtension(file?.name);
  if (!Number.isFinite(file?.size) || file.size <= 0) throw new Error('文件为空，请重新选择简历。');
  if (file.size > MAX_RESUME_BYTES) throw new Error('简历超过 10 MB，请压缩或只保留需要练习的经历。');
  return extension;
}
