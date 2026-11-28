'use strict';
let requestStep=1;
function resetRequest(){
 requestStep=1;
 purchase={name:'',amount:0,category:''};
}
function flowProgress(step){return `<div class="flow-progress"><span>Paso ${step} de 3</span><div aria-hidden="true">${[1,2,3].map(n=>`<i class="${n<=step?'done':''}"></i>`).join('')}</div></div>`}
function purchaseFlow(){
 if(state.request?.status==='pending')return stage==='junior'?status():stageStatus();
 const young=stage==='puppy';
 if(requestStep===2)return `${flowProgress(2)}<button class="back" data-flow-back="1">← Volver</button>${heading(young?'TU PEDIDO':'EL PRECIO',young?'¿Cuánto cuesta?':'¿Cuál es el precio?')}<p class="flow-description">${escapeHTML(purchase.name)}</p><form id="price-step"><label for="purchase-price">Precio en pesos</label><div class="price-input"><span aria-hidden="true">$</span><input id="purchase-price" name="amount" type="number" inputmode="numeric" min="1" max="1000000" step="1" placeholder="0" value="${purchase.amount||''}" required></div><p class="sub">Tenés ${money(state.available)} para usar.</p><p id="error" role="alert"></p><button class="primary">Ver mi pedido →</button></form><p class="flow-footnote">${young?'Tu alcancía queda guardada. 🐜':'El ahorro de tu bici queda separado.'}</p>`;
 const choices=[['Libros','📖','Un libro'],['Juegos','🎮',young?'Un juguete o juego':'Un juego'],['Comida','🍎','Algo para comer'],['Otros','✦','Otra cosa'],...(stage==='urban'?[['Suscripciones','↻','Una suscripción']]:[])];
 return `${flowProgress(1)}${heading(young?'TU IDEA':'EMPECEMOS',young?'¿Qué te gustaría?':'¿Qué querés comprar?')}<p class="flow-description">${young?'Elegimos una cosa a la vez.':'Elegí lo que más se parezca.'}</p><form id="idea-step"><fieldset class="category-picker"><legend class="sr-only">Tipo de compra</legend>${choices.map(([value,icon,title])=>`<label class="category-option"><input type="radio" name="category" value="${value}" ${purchase.category===value?'checked':''} required><span class="category-tile"><span class="category-icon" aria-hidden="true">${icon}</span><span>${title}</span><span class="category-check" aria-hidden="true">✓</span></span></label>`).join('')}</fieldset><label for="purchase-name">${young?'¿Cómo se llama?':'¿Qué es exactamente?'}</label><input id="purchase-name" name="item" maxlength="60" placeholder="${young?'Por ejemplo, un cuento':'Por ejemplo, un pase de temporada'}" value="${escapeHTML(purchase.name)}" required><p id="error" role="alert"></p><button class="primary">Seguir →</button></form><p class="flow-footnote">${young?'Mamá revisa tu pedido antes de comprar.':'Todavía no estás comprando nada.'}</p>`;
}
function purchaseReview(){
 const young=stage==='puppy',needs=needsPermission();
 return `${flowProgress(3)}<button class="back" data-flow-back="2">← Cambiar el precio</button>${heading(young?'UN ÚLTIMO PASITO':'TODO A LA VISTA',young?'¿Lo pedimos?':'¿Así está bien?')}<section class="purchase-summary"><span class="summary-icon" aria-hidden="true">${({Libros:'📖',Juegos:'🎮',Comida:'🍎',Suscripciones:'↻'})[purchase.category]||'✦'}</span><h3>${escapeHTML(purchase.name)}</h3><div class="amount">${money(purchase.amount)}</div><span class="sub">${escapeHTML(purchase.category)}</span></section><div class="purchase-impact"><div><span>Después de comprar</span><strong>${money(state.available-purchase.amount)}</strong></div><div><span>Para tu bici</span><strong>${money(state.saved)}</strong></div></div><p class="permission-hint">${young?'Mamá tiene que dar el sí. No se cobra al enviar.':needs?'Necesita permiso de mamá. Enviar el pedido no hace el cobro.':'Está dentro de tus reglas. Se cobra cuando confirmás.'}</p><p id="error" role="alert"></p><button class="primary" data-action="confirm">${needs?(young?'Mandárselo a mamá':'Pedir permiso'):'Confirmar compra'}</button><button class="text-btn flow-cancel" data-page="home">Ahora no</button>`;
}
function openPombo(){
 $('#pombo-content').innerHTML=stage==='junior'?pombo():stagePombo();
 vectorizeUI($('#pombo-content'));$('#pombo-panel').showModal();
}
document.addEventListener('click',e=>{
 const back=e.target.closest('[data-flow-back]');
 if(back){
  if($('#purchase-price'))purchase.amount=Number($('#purchase-price').value);
  requestStep=Number(back.dataset.flowBack);page='request';render(true);
 }
 if(e.target.closest('[data-open-pombo]'))openPombo();
 if(e.target.closest('[data-close-pombo]'))$('#pombo-panel').close();
 // Keep navigating to the content selected in Pombo while preserving native
 // modal focus handling for the small lesson dialogs.
 if(e.target.closest('#pombo-panel [data-page]'))$('#pombo-panel').close();
});
document.addEventListener('submit',e=>{
 if(!['idea-step','price-step'].includes(e.target.id))return;
 e.preventDefault();
 const data=new FormData(e.target);
 if(e.target.id==='idea-step'){
  const name=String(data.get('item')||'').trim(),category=String(data.get('category')||'');
  if(!name||!['Libros','Juegos','Comida','Otros','Suscripciones'].includes(category)){$('#error').textContent='Elegí una opción y escribí qué querés.';return}
  purchase.name=name;purchase.category=category;requestStep=2;render(true);return;
 }
 const amount=Number(data.get('amount'));
 if(!Number.isSafeInteger(amount)||amount<1){$('#error').textContent='Escribí un precio válido en pesos.';return}
 purchase.amount=amount;
 if(state.frozen){$('#error').textContent=stage==='puppy'?'Las compras están en pausa. Mamá puede ayudarte.':'Tu tarjeta está en pausa. Mamá tiene que revisarla.';return}
 if(amount>state.available){$('#error').textContent=`Te faltan ${money(amount-state.available)}. Podés esperar a tu próxima mesada.`;return}
 if(spentTotal()+amount>current().cap){$('#error').textContent='Este pedido supera tu tope semanal. Podés revisarlo con mamá.';return}
 page='review';render(true);
});
