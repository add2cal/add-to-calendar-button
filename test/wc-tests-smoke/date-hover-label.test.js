import { expect } from '@open-wc/testing';
import { clickSingleton, modalHost, subEventBtn } from '../helpers/dom.js';
import { mountAtcb } from '../helpers/mount.js';

const dateConfig = {
  name: 'Workshop',
  startDate: '2050-06-15',
  buttonStyle: 'date',
  trigger: 'click',
  options: ['google'],
};

function expectLabel(label) {
  expect(label.textContent).to.equal('R&D &amp; PlanningPart TwoFinal &lt;br&gt; [b]notes[/b]');
  expect(Array.from(label.children, (element) => element.tagName)).to.deep.equal(['BR', 'BR']);
  expect(Array.from(label.children, (element) => element.attributes.length)).to.deep.equal([0, 0]);
}

describe('Date hover labels', () => {
  it('DATE-LABEL-01: the main date hover label renders literal text and plain breaks', async () => {
    const { shadow } = await mountAtcb({ ...dateConfig, label: 'R&D &amp; Planning<BR />Part Two<br>Final &lt;br&gt; [b]notes[/b]' });
    expectLabel(shadow.querySelector('.atcb-date-btn-hover'));
  });

  it('DATE-LABEL-02: subevent hover labels render the same text and break format for custom translations', async () => {
    const dates = [{ startDate: '2050-06-15' }, { startDate: '2050-06-16' }];
    const { host } = await mountAtcb({ ...dateConfig, dates, customLabels: { 'label.addtocalendar': 'R&D &amp; Planning<BR />Part Two<br/>Final &lt;br&gt; [b]notes[/b]' } });
    await clickSingleton(host);
    try {
      for (const index of [1, 2]) expectLabel(subEventBtn(host, 'google', index).querySelector('.atcb-date-btn-hover'));
    } finally {
      modalHost(host)?.remove();
    }
  });
});
