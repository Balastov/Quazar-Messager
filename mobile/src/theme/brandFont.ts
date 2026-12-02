/**
 * Фирменный шрифт Quazar по умолчанию для всех Text и TextInput.
 * Шрифт подключён в Android: res/font/quazar.xml + MainApplication (ReactFontManager).
 * Стиль компонента идёт после нашего, поэтому явный fontFamily (например, monospace) сохраняется.
 */
import {Text, TextInput} from 'react-native';

export const BRAND_FONT = 'Quazar';

type WithRender = {render?: (props: any, ref: any) => any; __quazarFont?: boolean};

function applyBrandFont(component: unknown) {
  const c = component as WithRender;
  if (!c || typeof c.render !== 'function' || c.__quazarFont) return;
  const original = c.render;
  c.render = function render(props: any, ref: any) {
    return original.call(this, {...props, style: [{fontFamily: BRAND_FONT}, props.style]}, ref);
  };
  c.__quazarFont = true;
}

applyBrandFont(Text);
applyBrandFont(TextInput);
