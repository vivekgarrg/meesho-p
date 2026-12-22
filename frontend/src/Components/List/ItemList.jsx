import React,{ useEffect, useState } from 'react';
import { C, Table } from "../../ui";
import { API } from "../../lib/apiBase";
import ItemEdit from '../Helper/ItemEdit';

export default function ItemList({ handleEdit }) {
  const [loading, setLoading] = useState(false);
  const [data,    setData]    = useState([]);

  const load = async () => {
    setLoading(true);
    try {
      const res  = await fetch(`${API}/parent-prices/`);
      const json = await res.json();
      setData(json.results ?? []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  if (loading) return (
    <div style={{ textAlign: "center", padding: "20px 0", color: C.faint, fontSize: 13 }}>
      Loading parent items…
    </div>
  );

  if (data.length === 0) return (
    <div style={{ textAlign: "center", padding: "20px 0", color: C.faint, fontSize: 13, fontStyle: "italic" }}>
      No parent items yet — add one above.
    </div>
  );

  return (

      <Table wrapStyle={{ marginTop: 14 }}>
        <thead>
          <tr>
            {[
              { h: "Item ID",      align: "left"  },
              { h: "Price",        align: "right" },
              { h: "Tax %",        align: "center"},
              { h: "Packaging",    align: "right" },
              { h: "Final Price",  align: "right" },
              { h: "Linked SKUs",  align: "left"  },
              { h: "",             align: "left"  },
            ].map(({ h, align }, i) => (
              <th key={h || i} style={{ textAlign: align }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((item, i) => (
            <ItemEdit
              key={item.item_id}
              item={item}
              handleEdit={handleEdit}
              rowBg={i % 2 === 0 ? C.surface : C.subtle}
 />
          ))}
        </tbody>
      </Table>

  );
}
