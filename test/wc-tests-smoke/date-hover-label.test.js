import { expect } from '@open-wc/testing';
import { clickSingleton, modalHost, openList, optionEl, subEventBtn } from '../helpers/dom.js';
import { mountAtcb } from '../helpers/mount.js';

const dateConfig = {
  name: 'Workshop',
  startDate: '2050-06-15',
  buttonStyle: 'date',
  trigger: 'click',
  options: ['google'],
};

function expectLabel(label, rich = false) {
  expect(label.textContent).to.equal('R&D &amp; PlanningPart TwoFinal &lt;br&gt; notes');
  expect(Array.from(label.children, (element) => element.tagName)).to.deep.equal(rich ? ['BR', 'BR', 'STRONG'] : ['BR', 'BR']);
  expect(Array.from(label.children).every((element) => element.attributes.length === 0)).to.equal(true);
}

describe('Date hover labels', () => {
  it('DATE-LABEL-01: explicit date hover labels render only text and breaks', async () => {
    const { shadow } = await mountAtcb({ ...dateConfig, label: 'R&D &amp; Planning<BR />Part Two{br}Final &lt;br&gt; [b]notes[/b]' });
    expectLabel(shadow.querySelector('.atcb-date-btn-hover'));
    const literal = await mountAtcb({ ...dateConfig, label: 'Save [Team<br>Workshop] [<br class="wide] <br>">] [b]Room<BR />Two' });
    const hover = literal.shadow.querySelector('.atcb-date-btn-hover');
    expect(hover.textContent).to.equal('Save [TeamWorkshop] [<br class="wide] <br>">] [b]RoomTwo');
    expect(Array.from(hover.children, (element) => element.outerHTML)).to.deep.equal(['<br>', '<br>']);
  });

  it('DATE-LABEL-02: subevent hover labels use the same formatting for custom translations', async () => {
    const dates = [{ startDate: '2050-06-15' }, { startDate: '2050-06-16' }];
    const { host } = await mountAtcb({ ...dateConfig, dates, customLabels: { 'label.addtocalendar': 'R&D &amp; Planning<BR />Part Two<br/>Final &lt;br&gt; [b]notes[/b]' } });
    await clickSingleton(host);
    try {
      for (const index of [1, 2]) expectLabel(subEventBtn(host, 'google', index).querySelector('.atcb-date-btn-hover'), true);
    } finally {
      modalHost(host)?.remove();
    }
  });

  it('DATE-LABEL-03: explicit subevent hover labels render only text and breaks', async () => {
    const dates = [{ startDate: '2050-06-15' }, { startDate: '2050-06-16' }];
    const { host } = await mountAtcb({ ...dateConfig, dates, label: 'R&D &amp; Planning<BR />Part Two[br]Final &lt;br&gt; [b]notes[/b]' });
    await clickSingleton(host);
    try {
      for (const index of [1, 2]) expectLabel(subEventBtn(host, 'google', index).querySelector('.atcb-date-btn-hover'));
    } finally {
      modalHost(host)?.remove();
    }
  });
});

it('LABEL-01: explicit and option labels use distinct markup and plain accessible names', async () => {
  const config = { ...dateConfig, buttonStyle: 'default', options: ['apple', 'google'], label: '[b]Save[/b]<br>event', customLabels: { google: '{i}Google{/i}[br]<br class="spacer">' } };
  const { host, shadow } = await mountAtcb(config);
  expect(shadow.querySelector('button').getAttribute('aria-label')).to.equal('Save event: Workshop');
  const mainLabel = shadow.querySelector('.atcb-text');
  expect(mainLabel.textContent).to.equal('Saveevent');
  expect(Array.from(mainLabel.children, (element) => element.tagName)).to.deep.equal(['BR']);
  await openList(host);
  const option = optionEl(host, 'google');
  expect(option.querySelector('.atcb-text > em').textContent).to.equal('Google');
  expect(option.querySelectorAll('.atcb-text > br')).to.have.length(1);
  expect(option.getAttribute('aria-label')).to.equal('Google <br class="spacer">');
  const split = await mountAtcb({ ...config, buttonsList: true });
  expect(split.shadow.querySelector('button[id$="-google"] .atcb-text > em').textContent).to.equal('Google');
});
