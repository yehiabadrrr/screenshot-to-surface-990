// Browser only: our own copy of the spreadsheet library (public/vendor), loaded once, never from a CDN.
let loading: Promise<any> | undefined;

export function loadXlsx(): Promise<any> {
  const w = window as { XLSX?: unknown };
  if (w.XLSX) return Promise.resolve(w.XLSX);
  return (loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/xlsx.full.min.js';
    script.onload = () => resolve(w.XLSX);
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error('xlsx'));
    };
    document.head.appendChild(script);
  }));
}
