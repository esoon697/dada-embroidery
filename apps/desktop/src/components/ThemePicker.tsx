import { useState } from 'react';
import { chooseTheme, currentTheme, type Theme } from '../lib/theme';
import { Icon } from './Icons';
import { Select } from './Select';

const labels = { system: '跟随系统', light: '浅色模式', dark: '暗色模式' };

export function ThemePicker({ expanded = false }: { expanded?: boolean }) {
  const [theme, setTheme] = useState(currentTheme);
  return <label className={expanded ? 'theme-picker theme-picker--row' : 'theme-picker'} title={'外观 · ' + labels[theme]}>
    <Icon name={theme} size={18}/>
    {expanded && <>外观<small>{labels[theme]}</small><Icon name="chevronDown" size={15}/></>}
    <Select aria-label="外观主题" data-testid="theme-picker" value={theme} onChange={event => {
      const value = event.target.value as Theme;
      chooseTheme(value);
      setTheme(value);
    }}>
      {Object.entries(labels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
    </Select>
  </label>;
}
