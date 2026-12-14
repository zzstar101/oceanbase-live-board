import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FarewellPage } from '../src/web/pages/FarewellPage.tsx';

describe('FarewellPage static archive landing', () => {
  test('renders farewell message and both OceanBase and PowerContext logos/links without NaN', () => {
    const html = renderToStaticMarkup(createElement(FarewellPage));
    expect(html).toContain('下次大赛再见');
    expect(html).toContain('2026 OceanBase 数据库大赛');
    expect(html).toContain('alt="OceanBase"');
    expect(html).toContain('alt="PowerContext"');
    expect(html).toContain('https://www.oceanbase.com/');
    expect(html).toContain('https://github.com/oceanbase/powercontext');
    expect(html).not.toContain('NaN');
  });
});
