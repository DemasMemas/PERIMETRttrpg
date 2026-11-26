// Только представление чисел в интерфейсе; сохранённые игровые единицы не меняются.
const percentFields = {
    penetration:'Бронепробитие, %',
    deafening_coef:'Получаемое оглушение, % от обычного',
    deafeningCoef:'Получаемое оглушение, % от обычного',
    flash_protection:'Сила ослепления, % от обычной',
    flashProtection:'Сила ослепления, % от обычной',
    patient_infection_multiplier:'Риск заражения пациента, % от обычного',
    melee_strength_learning_multiplier:'Опыт Силы в ближнем бою, % от обычного',
    restore_fraction:'Восстановление прочности набора, %',
    requires_water_fraction:'Вода для применения, % бутылки',
    blocked_pain_return_fraction:'Возвращаемая боль, % от подавленной',
    organ_toughness_multiplier:'Живучесть органов, % от обычной',
    infection_multiplier:'Скорость развития заражения, % от обычной',
    rest_heal_multiplier:'Восстановление ОЗ на отдыхе, % от обычного',
    dose_multiplier:'Сила повторной дозы, % от обычной',
};
export function percentFieldLabel(key) {return percentFields[key]||null;}
export function toPercentInput(value) {return Number((Number(value)*100).toPrecision(15));}
export function fromPercentInput(value, original) {
    if(original!=null && Number(value)===toPercentInput(original))return Number(original);
    return Number((Number(value)/100).toPrecision(15));
}
