const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('app/static/js/utils.js','utf8');
const context=vm.createContext({});
vm.runInContext(source.slice(0,source.indexOf('export function showNotification')).replace('export function','function'),context);

test('вложенные ошибки свойств показывают причину вместо object Object',()=>{
    const message=context.getErrorMessage({error:{message:'Validation error',details:{attributes:[{protection:{physical:['Защита: от 0 до 100']},uses:['Использования: целое число']}]}}});
    assert.equal(message,'Проверьте поля: Защита: от 0 до 100; Использования: целое число');
});
test('обычные сообщения и плоские ошибки остаются читаемыми',()=>{
    assert.equal(context.getErrorMessage({error:'Недостаточно ОД'}),'Недостаточно ОД');
    assert.equal(context.getErrorMessage({error:{message:'Ошибка',details:{name:['Введите название']}}}),'Ошибка: Введите название');
    assert.equal(context.getErrorMessage({error:{details:{name:'Введите название'}}}),'Введите название');
});
