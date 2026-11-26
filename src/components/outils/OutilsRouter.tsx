import { useEffect, useState } from 'react';
import { getOutilBySlug } from '../../shared/outilsCatalog';
import { ArbreTransmissionTool } from './ArbreTransmissionTool';
import { ChecklistAuditFoncierTool } from './ChecklistAuditFoncierTool';
import { ChronologieTransmissionTool } from './ChronologieTransmissionTool';
import { ConvertisseurCadastreTool } from './ConvertisseurCadastreTool';
import { DiagnosticMaturiteTool } from './DiagnosticMaturiteTool';
import { EstimateurFraisTool } from './EstimateurFraisTool';
import { ModeleDemandeArchivesTool } from './ModeleDemandeArchivesTool';
import { OrientationDemarchesTool } from './OrientationDemarchesTool';
import { OutilLayout } from './OutilLayout';
import { OutilsHubView } from './OutilsHubView';
import { SimulateurIndivisionTool } from './SimulateurIndivisionTool';
import { VerificationCertificatTool } from './VerificationCertificatTool';

interface OutilsRouterProps {
  pathname: string;
  onNavigatePath: (path: string) => void;
}

export function OutilsRouter({ pathname, onNavigatePath }: OutilsRouterProps) {
  const [dynamicCtaHref, setDynamicCtaHref] = useState<string | undefined>(undefined);

  useEffect(() => {
    setDynamicCtaHref(undefined);
  }, [pathname]);

  const normalized = pathname.replace(/\/+$/, '');
  if (normalized === '/outils') {
    return <OutilsHubView onNavigatePath={onNavigatePath} />;
  }

  const slug = normalized.replace(/^\/outils\//, '');
  const outil = getOutilBySlug(slug);

  if (!outil) {
    return <OutilsHubView onNavigatePath={onNavigatePath} />;
  }

  let widget: React.ReactNode = null;
  let ctaHrefOverride: string | undefined;

  switch (outil.slug) {
    case 'simulateur-indivision-succession':
      widget = <SimulateurIndivisionTool onPrefillHrefChange={setDynamicCtaHref} />;
      ctaHrefOverride = dynamicCtaHref;
      break;
    case 'checklist-audit-foncier':
      widget = <ChecklistAuditFoncierTool onPrefillHrefChange={setDynamicCtaHref} />;
      ctaHrefOverride = dynamicCtaHref;
      break;
    case 'diagnostic-maturite-patrimoniale':
      widget = <DiagnosticMaturiteTool />;
      break;
    case 'orientation-demarches-foncieres':
      widget = <OrientationDemarchesTool />;
      break;
    case 'arbre-transmission-familiale':
      widget = <ArbreTransmissionTool onPrefillHrefChange={setDynamicCtaHref} />;
      ctaHrefOverride = dynamicCtaHref;
      break;
    case 'estimateur-frais-regularisation':
      widget = <EstimateurFraisTool />;
      break;
    case 'convertisseur-cadastre-historique':
      widget = <ConvertisseurCadastreTool />;
      break;
    case 'modele-demande-archives':
      widget = <ModeleDemandeArchivesTool />;
      break;
    case 'chronologie-transmission-bien':
      widget = <ChronologieTransmissionTool onPrefillHrefChange={setDynamicCtaHref} />;
      ctaHrefOverride = dynamicCtaHref;
      break;
    case 'verification-certificat-titrement':
      widget = <VerificationCertificatTool />;
      break;
  }

  return (
    <OutilLayout
      key={outil.slug}
      outil={outil}
      onNavigatePath={onNavigatePath}
      ctaHrefOverride={ctaHrefOverride}
    >
      {widget}
    </OutilLayout>
  );
}
