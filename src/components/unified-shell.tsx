import { createElement, type CSSProperties, type ReactNode } from 'react';
import shell from '@/generated/unified-shell.json';

type ShellNode = string | { tag:string; props:Record<string,string|boolean|CSSProperties>; children:ShellNode[] };
function render(node:ShellNode,index:number):ReactNode {
  if (typeof node==='string') return node;
  const props:Record<string,string|boolean|CSSProperties|number>={...node.props,key:index};
  if (node.tag==='iframe' && node.props.id==='drevantaFirstRun') props.src='/workspace-enhancements/onboarding.html';
  const children=(node.children || []).map(render);
  if (node.tag==='footer' && node.props.className==='page-footer') children.push(createElement('a',{key:'design-reference',className:'unified-design-reference',href:'/design-system/'},'Design system'));
  return createElement(node.tag,props,...children);
}
export function UnifiedShell() { return <>{(shell as ShellNode[]).map(render)}</>; }
