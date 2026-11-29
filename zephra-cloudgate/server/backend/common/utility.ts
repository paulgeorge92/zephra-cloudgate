export function formatUrl(url: string | undefined): string {
    if (!url) return '';
    const protocolRegex = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
    if (protocolRegex.test(url)) {
      return url;
    }
    return `https://${url}`;
  }