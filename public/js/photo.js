(function () {
  'use strict';

  const MAX_DATA_URL_LENGTH = 1024 * 1024;

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('This image could not be read. Please choose another photo.'));
      };
      image.src = url;
    });
  }

  function canvasToJpeg(canvas, quality) {
    return canvas.toDataURL('image/jpeg', quality);
  }

  // Resize and reduce JPEG quality until the complete data URL is under 1 MB.
  async function compressPhoto(file) {
    if (!file) throw new Error('Choose a photo first.');
    if (!file.type.startsWith('image/')) throw new Error('Please choose an image file.');

    const image = await loadImage(file);
    let width = image.naturalWidth;
    let height = image.naturalHeight;
    const maxDimension = 1400;
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Photo compression is not available in this browser.');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);

      for (let quality = 0.9; quality >= 0.35; quality -= 0.1) {
        const dataUrl = canvasToJpeg(canvas, quality);
        if (dataUrl.length <= MAX_DATA_URL_LENGTH) return dataUrl;
      }

      width = Math.max(1, Math.round(width * 0.75));
      height = Math.max(1, Math.round(height * 0.75));
    }

    throw new Error('The photo is still too large after compression. Please choose a smaller image.');
  }

  window.SadakPhoto = {
    compressPhoto,
  };
})();
