import { Icon } from '../../components/Icon';
import type { GuideItem } from './featureGuides';
import './feature-guide.css';

export function FeatureGuide({ items }: { items: GuideItem[] }) {
  return <details className="feature-guide">
    <summary><Icon name="help" />How it works<Icon name="chev" /></summary>
    <dl className="feature-guide-items">
      {items.map(({ title, description }) => <div key={title}><dt>{title}</dt><dd>{description}</dd></div>)}
    </dl>
  </details>;
}
