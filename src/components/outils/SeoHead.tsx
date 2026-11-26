import { useEffect } from 'react';

interface SeoHeadProps {
  title: string;
  description: string;
  canonicalPath: string;
  enableAdSense?: boolean;
  schemaName?: string;
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.querySelector(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

export function SeoHead({
  title,
  description,
  canonicalPath,
  enableAdSense = false,
  schemaName,
}: SeoHeadProps) {
  useEffect(() => {
    document.title = title;
    const origin = window.location.origin;
    const fullUrl = `${origin}${canonicalPath}`;

    upsertMeta('name', 'description', description);
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', description);
    upsertMeta('property', 'og:url', fullUrl);
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', description);

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', fullUrl);

    if (schemaName) {
      let ld = document.getElementById('lrp-outil-jsonld') as HTMLScriptElement | null;
      if (!ld) {
        ld = document.createElement('script');
        ld.id = 'lrp-outil-jsonld';
        ld.type = 'application/ld+json';
        document.head.appendChild(ld);
      }
      ld.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: schemaName,
        applicationCategory: 'UtilityApplication',
        operatingSystem: 'All',
        url: fullUrl,
        description,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'EUR',
        },
        provider: {
          '@type': 'Organization',
          name: 'La Route du Patrimoine · GTIPP & Maître Jean-Marie',
        },
      });
    }

    const adsenseClient = String(import.meta.env.VITE_ADSENSE_CLIENT_ID || '').trim();
    if (enableAdSense && adsenseClient.startsWith('ca-pub-')) {
      upsertMeta('name', 'google-adsense-account', adsenseClient);
      if (!document.getElementById('lrp-adsense-script')) {
        const script = document.createElement('script');
        script.id = 'lrp-adsense-script';
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(adsenseClient)}`;
        document.head.appendChild(script);
      }
    }
  }, [title, description, canonicalPath, enableAdSense, schemaName]);

  return null;
}
