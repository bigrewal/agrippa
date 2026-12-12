import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm);

function plain(node) {
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(plain).join('');
}
function inline(nodes, marks = []) {
  return (nodes ?? []).flatMap(node => {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'html') {
      const text = node.value ?? '';
      if (!text) return [];
      const applied = node.type === 'inlineCode' ? [...marks, { type:'code' }] : marks;
      return [{ type:'text', text, ...(applied.length ? {marks:applied} : {}) }];
    }
    if (node.type === 'break') return [{type:'hardBreak'}];
    if (node.type === 'image') return node.alt ? [{ type:'text', text:node.alt }] : [];
    const kind = {strong:'strong',emphasis:'em',delete:'strike'}[node.type];
    if (kind) return inline(node.children, [...marks,{type:kind}]);
    if (node.type === 'link' && /^(https?:|mailto:)/i.test(node.url)) return inline(node.children, [...marks,{type:'link',attrs:{href:node.url}}]);
    return inline(node.children, marks);
  });
}
function paragraph(text) { return { type:'paragraph', ...(text ? {content:[{type:'text',text}]} : {}) }; }
function blocks(nodes) {
  return (nodes ?? []).flatMap(node => {
    if (node.type === 'paragraph' || node.type === 'heading') {
      const content = inline(node.children);
      return [{type:node.type, ...(node.type === 'heading' ? {attrs:{level:Math.min(6,Math.max(1,node.depth))}} : {}), ...(content.length ? {content} : {})}];
    }
    if (node.type === 'list') return [{type:node.ordered ? 'orderedList' : 'bulletList', ...(node.ordered && node.start > 1 ? {attrs:{order:node.start}} : {}), content:(node.children ?? []).map(item => ({type:'listItem',content:blocks(item.children)}))}];
    if (node.type === 'blockquote') return [{type:'blockquote',content:blocks(node.children)}];
    if (node.type === 'code') return [{type:'codeBlock', ...(node.lang ? {attrs:{language:node.lang}} : {}), ...(node.value ? {content:[{type:'text',text:node.value}]} : {})}];
    if (node.type === 'thematicBreak') return [{type:'rule'}];
    if (node.type === 'table') return (node.children ?? []).map(row => paragraph((row.children ?? []).map(plain).join(' | ')));
    if (node.type === 'html') return [paragraph(node.value)];
    const content = plain(node);
    return content ? [paragraph(content)] : [];
  });
}
export function markdownToAdf(markdown) {
  const content = blocks(parser.parse(markdown).children);
  return {type:'doc',version:1,content:content.length ? content : [paragraph('')]};
}
