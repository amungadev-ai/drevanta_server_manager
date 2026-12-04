export type AppStatus = 'Ready' | 'Running' | 'Stopped' | 'Draft' | 'Building';
export type Framework = 'Next.js' | 'Node.js' | 'Docker';
export type AppRecord = {
  id: string; name: string; framework: Framework; repo: string; branch: string;
  domain: string; status: AppStatus; time: string; commit: string;
};
export type Deployment = { id: string; app: string; branch: string; commit: string; hash: string; status: 'Ready' | 'Building' | 'Failed'; time: string; duration: string };
export type DomainRecord = { id: string; name: string; appId: string; ssl: boolean; status: 'Active' | 'Pending DNS' };
export const initialDomains: DomainRecord[] = [
  { id: 'dom-1', name: 'portfolio.example.com', appId: 'portfolio', ssl: true, status: 'Active' },
  { id: 'dom-2', name: 'shop.example.com', appId: 'storefront', ssl: true, status: 'Active' },
  { id: 'dom-3', name: 'api.example.com', appId: 'api-service', ssl: true, status: 'Active' },
  { id: 'dom-4', name: 'media.example.com', appId: 'media', ssl: true, status: 'Active' },
];
export const initialApps: AppRecord[] = [
  { id: 'portfolio', name: 'portfolio', framework: 'Next.js', repo: 'my-workspace/portfolio', branch: 'main', domain: 'portfolio.example.com', status: 'Ready', time: '24m ago', commit: 'Update homepage content' },
  { id: 'storefront', name: 'storefront', framework: 'Next.js', repo: 'my-workspace/storefront', branch: 'main', domain: 'shop.example.com', status: 'Ready', time: '1h ago', commit: 'Add product collection page' },
  { id: 'api-service', name: 'api-service', framework: 'Node.js', repo: 'my-workspace/api-service', branch: 'main', domain: 'api.example.com', status: 'Running', time: '3h ago', commit: 'Improve response caching' },
];
export const initialDeployments: Deployment[] = [
  { id: 'deploy-1', app: 'portfolio', branch: 'main', commit: 'Update homepage content', hash: '9f2c1a8', status: 'Ready', time: '24m ago', duration: '32s' },
  { id: 'deploy-2', app: 'storefront', branch: 'main', commit: 'Add product collection page', hash: 'a84d3e1', status: 'Ready', time: '1h ago', duration: '47s' },
  { id: 'deploy-3', app: 'api-service', branch: 'main', commit: 'Improve response caching', hash: 'c7b291f', status: 'Ready', time: '3h ago', duration: '18s' },
  { id: 'deploy-4', app: 'portfolio', branch: 'main', commit: 'Adjust header spacing', hash: '5ad38c2', status: 'Ready', time: 'Yesterday', duration: '28s' },
];
export const palettes = [
  { value: 'original', label: 'Original · Teal' }, { value: 'slate', label: 'Slate & Charcoal' },
  { value: 'sand', label: 'Sand & Saddle' }, { value: 'sage', label: 'Sage & Burgundy' },
  { value: 'mauve', label: 'Mauve Meadow' },
];
export const navigation = [
  { href: '/', label: 'Overview', icon: 'overview', group: 'Workspace' },
  { href: '/monitoring/', label: 'Monitoring', icon: 'monitoring', group: 'Workspace' },
  { href: '/applications/', label: 'Applications', icon: 'applications', group: 'Hosting' },
  { href: '/deployments/', label: 'Deployments', icon: 'deployments', group: 'Hosting' },
  { href: '/domains/', label: 'Domains & DNS', icon: 'domains', group: 'Hosting' },
  { href: '/databases/', label: 'Databases', icon: 'databases', group: 'Hosting' },
  { href: '/design-system/', label: 'Design system', icon: 'design', group: 'Workspace tools' },
  { href: '/settings/', label: 'Settings', icon: 'settings', group: 'Workspace tools' },
];
